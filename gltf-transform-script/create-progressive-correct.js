#!/usr/bin/env node
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { simplify, weld, draco, cloneDocument } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const INPUT_FILE = process.argv[2] || './Assets/WoodenSofa/wooden_sofa.glb';
const OUTPUT_DIR = process.argv[3] || './Assets/WoodenSofaProgressive';

// LOD configuration
const MESH_LOD_RATIOS = [1.0, 0.5, 0.25, 0.15];
const TEXTURE_LOD_SIZES = [2048, 1024, 512, 256];

// Create output directory
if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// Initialize dependencies
await MeshoptSimplifier.ready;
const dracoEncoder = await draco3d.createEncoderModule();
const dracoDecoder = await draco3d.createDecoderModule();

// Initialize IO
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptSimplifier,
    'meshopt.encoder': MeshoptSimplifier,
    'draco3d.decoder': dracoDecoder,
    'draco3d.encoder': dracoEncoder,
  });

console.log('\n🚀 Creating Progressive glTF (CORRECT)\n');
console.log(`Input:  ${INPUT_FILE}`);
console.log(`Output: ${OUTPUT_DIR}\n`);

// Helper functions
function generateGUID() {
  return crypto.randomUUID();
}

function calculateHash(data) {
  const hash = crypto.createHash('md5').update(data).digest();
  return hash.readInt32LE(0).toString(); // Return as STRING
}

function calculateDensity(mesh) {
  let totalVertices = 0;
  let totalIndices = 0;
  
  for (const prim of mesh.listPrimitives()) {
    const position = prim.getAttribute('POSITION');
    const indices = prim.getIndices();
    if (position) totalVertices += position.getCount();
    if (indices) totalIndices += indices.getCount();
  }
  
  const triangleCount = totalIndices / 3;
  // Density should be triangle count, not ratio
  return triangleCount;
}

// Removed - not needed

// Load source model
console.log('📂 Loading source model...');
const document = await io.read(INPUT_FILE);

// Step 1: Create mesh LODs
console.log('\n📐 Creating mesh LODs...');
const meshLODs = new Map();

for (const mesh of document.getRoot().listMeshes()) {
  const meshGUID = generateGUID();
  const meshName = mesh.getName() || `mesh_${meshLODs.size}`;
  const lods = [];
  
  console.log(`\n  ${meshName}`);
  
  for (let i = 0; i < MESH_LOD_RATIOS.length; i++) {
    const ratio = MESH_LOD_RATIOS[i];
    
    // Create a NEW document with ONLY this mesh
    const lodDoc = new Document();
    const lodRoot = lodDoc.getRoot();
    const lodBuffer = lodDoc.createBuffer();
    const lodScene = lodDoc.createScene();
    const lodNode = lodDoc.createNode();
    
    // Create a new mesh and copy primitives
    const lodMesh = lodDoc.createMesh(mesh.getName());
    
    for (const prim of mesh.listPrimitives()) {
      const newPrim = lodDoc.createPrimitive();
      
      // Copy attributes
      for (const semantic of prim.listSemantics()) {
        const attr = prim.getAttribute(semantic);
        if (attr) {
          const newAttr = lodDoc.createAccessor();
          newAttr.setArray(attr.getArray().slice());
          newAttr.setType(attr.getType());
          newAttr.setBuffer(lodBuffer);
          newPrim.setAttribute(semantic, newAttr);
        }
      }
      
      // Copy indices
      const indices = prim.getIndices();
      if (indices) {
        const newIndices = lodDoc.createAccessor();
        newIndices.setArray(indices.getArray().slice());
        newIndices.setType(indices.getType());
        newIndices.setBuffer(lodBuffer);
        newPrim.setIndices(newIndices);
      }
      
      // Copy material
      const mat = prim.getMaterial();
      if (mat) {
        const newMat = lodDoc.createMaterial(mat.getName());
        // Copy basic material properties
        newMat.setBaseColorFactor(mat.getBaseColorFactor());
        newMat.setMetallicFactor(mat.getMetallicFactor());
        newMat.setRoughnessFactor(mat.getRoughnessFactor());
        newPrim.setMaterial(newMat);
      }
      
      lodMesh.addPrimitive(newPrim);
    }
    
    lodNode.setMesh(lodMesh);
    lodScene.addChild(lodNode);
    lodRoot.setDefaultScene(lodScene);
    
    // Apply simplification
    if (ratio < 1.0) {
      await lodDoc.transform(
        weld({ tolerance: 0.0001 }),
        simplify({
          simplifier: MeshoptSimplifier,
          ratio: ratio,
          error: 0.001,
        })
      );
    }
    
    // Apply Draco compression
    await lodDoc.transform(
      draco({
        quantizePosition: 14,
        quantizeNormal: 10,
        quantizeTexcoord: 12,
        quantizeColor: 8,
      })
    );
    
    const finalMesh = lodDoc.getRoot().listMeshes()[0];
    const density = calculateDensity(finalMesh);
    
    let vertexCount = 0;
    let indexCount = 0;
    for (const prim of finalMesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      const idx = prim.getIndices();
      if (pos) vertexCount += pos.getCount();
      if (idx) indexCount += idx.getCount();
    }
    
    // Save LOD file
    const lodFileName = `mesh_lod_${i}_${meshGUID}.glb`;
    const lodFilePath = path.join(OUTPUT_DIR, lodFileName);
    await io.write(lodFilePath, lodDoc);
    
    const lodData = fs.readFileSync(lodFilePath);
    const hash = calculateHash(lodData);
    
    lods.push({
      path: lodFileName,
      hash: hash,
      density: density,
      vertexCount: vertexCount,
      indexCount: indexCount,
    });
    
    console.log(`    LOD ${i}: ${vertexCount} verts, density: ${density.toFixed(0)}, hash: ${hash}`);
  }
  
  meshLODs.set(mesh, {
    guid: meshGUID,
    name: meshName,
    lods: lods,
    density: lods[0].density,
  });
}

// Step 2: Create texture LODs
console.log('\n🖼️  Creating texture LODs...');
const textureLODs = new Map();

for (const texture of document.getRoot().listTextures()) {
  const textureGUID = generateGUID();
  const textureName = texture.getName() || `texture_${textureLODs.size}`;
  const image = texture.getImage();
  
  if (!image) continue;
  
  console.log(`\n  ${textureName}`);
  
  const lods = [];
  
  for (let i = 0; i < TEXTURE_LOD_SIZES.length; i++) {
    const size = TEXTURE_LOD_SIZES[i];
    
    const resizedImage = await sharp(image)
      .resize(size, size, { fit: 'inside' })
      .png()
      .toBuffer();
    
    // Create a NEW document with ONLY this texture
    const texDoc = new Document();
    const texRoot = texDoc.getRoot();
    const texBuffer = texDoc.createBuffer();
    const texScene = texDoc.createScene();
    const texNode = texDoc.createNode();
    
    const texTexture = texDoc.createTexture();
    texTexture.setImage(resizedImage);
    texTexture.setMimeType('image/png');
    
    const texMaterial = texDoc.createMaterial();
    texMaterial.setBaseColorTexture(texTexture);
    
    // Create a simple quad mesh to hold the texture
    const texMesh = texDoc.createMesh();
    const texPrim = texDoc.createPrimitive();
    
    // Add minimal geometry (a single triangle)
    const positions = texDoc.createAccessor();
    positions.setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
    positions.setType('VEC3');
    positions.setBuffer(texBuffer);
    texPrim.setAttribute('POSITION', positions);
    
    const indices = texDoc.createAccessor();
    indices.setArray(new Uint16Array([0, 1, 2]));
    indices.setType('SCALAR');
    indices.setBuffer(texBuffer);
    texPrim.setIndices(indices);
    
    texPrim.setMaterial(texMaterial);
    texMesh.addPrimitive(texPrim);
    
    texNode.setMesh(texMesh);
    texScene.addChild(texNode);
    texRoot.setDefaultScene(texScene);
    
    // Save texture LOD file
    const lodFileName = `image_${i}_${textureGUID}.glb`;
    const lodFilePath = path.join(OUTPUT_DIR, lodFileName);
    await io.write(lodFilePath, texDoc);
    
    const lodData = fs.readFileSync(lodFilePath);
    const hash = calculateHash(lodData);
    
    lods.push({
      path: lodFileName,
      hash: hash,
      width: size,
      height: size,
    });
    
    console.log(`    LOD ${i}: ${size}x${size}, hash: ${hash}`);
  }
  
  textureLODs.set(texture, {
    guid: textureGUID,
    lods: lods,
  });
}

// Step 3: Create base file (lowest quality)
console.log('\n📦 Creating base progressive file...');
const baseDoc = await cloneDocument(document);

// Apply lowest quality settings
await baseDoc.transform(
  weld({ tolerance: 0.0001 }),
  simplify({
    simplifier: MeshoptSimplifier,
    ratio: MESH_LOD_RATIOS[MESH_LOD_RATIOS.length - 1],
    error: 0.001,
  }),
  draco({
    quantizePosition: 14,
    quantizeNormal: 10,
    quantizeTexcoord: 12,
  })
);

// Resize textures to lowest quality
for (const texture of baseDoc.getRoot().listTextures()) {
  const image = texture.getImage();
  if (!image) continue;
  
  const smallImage = await sharp(image)
    .resize(TEXTURE_LOD_SIZES[TEXTURE_LOD_SIZES.length - 1], 
            TEXTURE_LOD_SIZES[TEXTURE_LOD_SIZES.length - 1], 
            { fit: 'inside' })
    .png()
    .toBuffer();
  
  texture.setImage(smallImage);
  texture.setMimeType('image/png');
}

// Step 4: Add NEEDLE_progressive extension
console.log('\n✨ Adding NEEDLE_progressive extension...');

const OUTPUT_FILE = path.join(OUTPUT_DIR, 'model.glb');
await io.write(OUTPUT_FILE, baseDoc);

// Read and modify GLB
const glbBuffer = fs.readFileSync(OUTPUT_FILE);
const jsonChunkLength = glbBuffer.readUInt32LE(12);
const jsonChunkStart = 20;
const jsonChunkEnd = jsonChunkStart + jsonChunkLength;
const jsonString = glbBuffer.toString('utf8', jsonChunkStart, jsonChunkEnd);
const jsonDoc = JSON.parse(jsonString);

// Add extension to meshes
jsonDoc.meshes = jsonDoc.meshes || [];
let meshIndex = 0;
for (const mesh of document.getRoot().listMeshes()) {
  const lodInfo = meshLODs.get(mesh);
  if (lodInfo && jsonDoc.meshes[meshIndex]) {
    jsonDoc.meshes[meshIndex].extensions = jsonDoc.meshes[meshIndex].extensions || {};
    jsonDoc.meshes[meshIndex].extensions.NEEDLE_progressive = {
      guid: lodInfo.guid,
      density: lodInfo.density,
      lods: lodInfo.lods,
    };
  }
  meshIndex++;
}

// Add extension to textures
jsonDoc.textures = jsonDoc.textures || [];
let textureIndex = 0;
for (const texture of document.getRoot().listTextures()) {
  const lodInfo = textureLODs.get(texture);
  if (lodInfo && jsonDoc.textures[textureIndex]) {
    jsonDoc.textures[textureIndex].extensions = jsonDoc.textures[textureIndex].extensions || {};
    jsonDoc.textures[textureIndex].extensions.NEEDLE_progressive = {
      guid: lodInfo.guid,
      lods: lodInfo.lods,
    };
  }
  textureIndex++;
}

// Add extension to root
jsonDoc.extensionsUsed = jsonDoc.extensionsUsed || [];
if (!jsonDoc.extensionsUsed.includes('NEEDLE_progressive')) {
  jsonDoc.extensionsUsed.push('NEEDLE_progressive');
}

// Write modified JSON back
const newJsonString = JSON.stringify(jsonDoc);
const newJsonBuffer = Buffer.from(newJsonString);
const paddedJsonLength = Math.ceil(newJsonBuffer.length / 4) * 4;
const paddedJsonBuffer = Buffer.alloc(paddedJsonLength, 0x20);
newJsonBuffer.copy(paddedJsonBuffer);

// Reconstruct GLB
const binChunkStart = jsonChunkEnd;
const binChunkLength = glbBuffer.readUInt32LE(binChunkStart);
const binChunkType = glbBuffer.readUInt32LE(binChunkStart + 4);
const binChunkData = glbBuffer.slice(binChunkStart + 8, binChunkStart + 8 + binChunkLength);

const newGlbLength = 12 + 8 + paddedJsonLength + 8 + binChunkLength;
const newGlbBuffer = Buffer.alloc(newGlbLength);

// Header
newGlbBuffer.writeUInt32LE(0x46546C67, 0); // magic
newGlbBuffer.writeUInt32LE(2, 4); // version
newGlbBuffer.writeUInt32LE(newGlbLength, 8); // length

// JSON chunk
newGlbBuffer.writeUInt32LE(paddedJsonLength, 12);
newGlbBuffer.writeUInt32LE(0x4E4F534A, 16); // "JSON"
paddedJsonBuffer.copy(newGlbBuffer, 20);

// BIN chunk
newGlbBuffer.writeUInt32LE(binChunkLength, 20 + paddedJsonLength);
newGlbBuffer.writeUInt32LE(binChunkType, 20 + paddedJsonLength + 4);
binChunkData.copy(newGlbBuffer, 20 + paddedJsonLength + 8);

fs.writeFileSync(OUTPUT_FILE, newGlbBuffer);

const stats = fs.statSync(OUTPUT_FILE);
console.log('\n✅ Complete!');
console.log(`   Base file: ${OUTPUT_FILE} (${(stats.size / 1024).toFixed(2)} KB)`);
console.log(`   All files in: ${OUTPUT_DIR}`);
console.log(`   Total mesh LODs: ${Array.from(meshLODs.values()).reduce((sum, m) => sum + m.lods.length, 0)}`);
console.log(`   Total texture LODs: ${Array.from(textureLODs.values()).reduce((sum, t) => sum + t.lods.length, 0)}`);
console.log('\n💡 All LOD files are in the SAME directory as model.glb');
console.log('   Each LOD file contains ONLY ONE mesh/texture with unique hash!');
