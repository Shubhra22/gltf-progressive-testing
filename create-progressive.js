#!/usr/bin/env node
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { simplify, weld, draco, textureCompress, cloneDocument } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const INPUT_FILE = process.argv[2] || './Chair.glb';
const OUTPUT_DIR = './output';
const inputBaseName = path.basename(INPUT_FILE, '.glb');
const OUTPUT_FILE = path.join(OUTPUT_DIR, `${inputBaseName}_progressive.glb`);
const LODS_DIR = path.join(OUTPUT_DIR, 'lods');

// LOD configuration
const MESH_LOD_RATIOS = [1.0, 0.5, 0.25, 0.15]; // Vertex reduction ratios
const TEXTURE_LOD_SIZES = [2048, 1024, 512, 256]; // Texture resolutions

// Create output directories
if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
if (!fs.existsSync(LODS_DIR)) fs.mkdirSync(LODS_DIR, { recursive: true });

// Initialize meshoptimizer and draco
await MeshoptSimplifier.ready;
const dracoEncoder = await draco3d.createEncoderModule();
const dracoDecoder = await draco3d.createDecoderModule();

// Initialize IO with extensions
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptSimplifier,
    'meshopt.encoder': MeshoptSimplifier,
    'draco3d.decoder': dracoDecoder,
    'draco3d.encoder': dracoEncoder,
  });

console.log('🚀 Creating Needle-style progressive glTF...\n');

// Load the source model
console.log(`📂 Loading: ${INPUT_FILE}`);
const document = await io.read(INPUT_FILE);

// Helper: Generate GUID
function generateGUID() {
  return crypto.randomUUID();
}

// Helper: Calculate hash
function calculateHash(data) {
  return crypto.createHash('md5').update(data).digest('hex').slice(0, 8);
}

// Helper: Calculate mesh density
function calculateDensity(mesh) {
  let totalVertices = 0;
  let totalIndices = 0;
  
  for (const prim of mesh.listPrimitives()) {
    const position = prim.getAttribute('POSITION');
    const indices = prim.getIndices();
    if (position) totalVertices += position.getCount();
    if (indices) totalIndices += indices.getCount();
  }
  
  // Simple density metric: vertices per triangle
  const triangleCount = totalIndices / 3;
  return triangleCount > 0 ? totalVertices / triangleCount : 0;
}

// Step 1: Create mesh LODs
console.log('\n📐 Creating mesh LODs...');
const meshLODs = new Map();

for (const mesh of document.getRoot().listMeshes()) {
  const meshGUID = generateGUID();
  const meshName = mesh.getName() || `mesh_${meshLODs.size}`;
  const lods = [];
  
  console.log(`\n  Processing mesh: ${meshName}`);
  
  for (let i = 0; i < MESH_LOD_RATIOS.length; i++) {
    const ratio = MESH_LOD_RATIOS[i];
    const lodDoc = await cloneDocument(document);
    
    // Simplify if not the highest LOD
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
    
    // Get the mesh from the cloned document
    const lodMesh = lodDoc.getRoot().listMeshes()[meshLODs.size];
    const density = calculateDensity(lodMesh);
    
    // Count vertices and indices
    let vertexCount = 0;
    let indexCount = 0;
    for (const prim of lodMesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      const idx = prim.getIndices();
      if (pos) vertexCount += pos.getCount();
      if (idx) indexCount += idx.getCount();
    }
    
    // Save LOD file
    const lodFileName = `mesh_lod_${i}_${meshGUID}.glb`;
    const lodFilePath = path.join(LODS_DIR, lodFileName);
    await io.write(lodFilePath, lodDoc);
    
    const lodData = fs.readFileSync(lodFilePath);
    const hash = calculateHash(lodData);
    
    lods.push({
      path: `lods/${lodFileName}`,
      hash: hash,
      density: density,
      vertexCount: vertexCount,
      indexCount: indexCount,
    });
    
    console.log(`    LOD ${i}: ${vertexCount} verts, ${indexCount} indices (${ratio * 100}%)`);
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
  
  console.log(`\n  Processing texture: ${textureName}`);
  
  const lods = [];
  
  for (let i = 0; i < TEXTURE_LOD_SIZES.length; i++) {
    const size = TEXTURE_LOD_SIZES[i];
    
    // Resize image using sharp
    const resizedImage = await sharp(image)
      .resize(size, size, { fit: 'inside' })
      .png()
      .toBuffer();
    
    // Create a new document with just this texture
    const texDoc = await cloneDocument(document);
    const texDocTexture = texDoc.getRoot().listTextures()[textureLODs.size];
    texDocTexture.setImage(resizedImage);
    texDocTexture.setMimeType('image/png');
    
    // Save texture LOD file
    const lodFileName = `image_${i}_${textureGUID}.glb`;
    const lodFilePath = path.join(LODS_DIR, lodFileName);
    await io.write(lodFilePath, texDoc);
    
    const lodData = fs.readFileSync(lodFilePath);
    const hash = calculateHash(lodData);
    
    lods.push({
      path: `lods/${lodFileName}`,
      hash: hash,
      width: size,
      height: size,
    });
    
    console.log(`    LOD ${i}: ${size}x${size}`);
  }
  
  textureLODs.set(texture, {
    guid: textureGUID,
    lods: lods,
  });
}

// Step 3: Create base file with lowest LODs embedded
console.log('\n📦 Creating base progressive file...');
const baseDoc = await cloneDocument(document);

// Simplify to lowest LOD for base file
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

// Compress textures to lowest resolution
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

// Step 4: Save base file first, then manually add NEEDLE_progressive extension
console.log('\n✨ Adding NEEDLE_progressive extension...');

// Save base file
await io.write(OUTPUT_FILE, baseDoc);

// Read the GLB file and parse it
const glbBuffer = fs.readFileSync(OUTPUT_FILE);
const jsonChunkLength = glbBuffer.readUInt32LE(12);
const jsonChunkStart = 20;
const jsonChunkEnd = jsonChunkStart + jsonChunkLength;
const jsonString = glbBuffer.toString('utf8', jsonChunkStart, jsonChunkEnd);
const jsonDoc = JSON.parse(jsonString);

// Add extension to meshes
jsonDoc.meshes = jsonDoc.meshes || [];
let meshIndex = 0;
for (const mesh of baseDoc.getRoot().listMeshes()) {
  const lodInfo = meshLODs.get(document.getRoot().listMeshes()[meshIndex]);
  if (lodInfo) {
    jsonDoc.meshes[meshIndex].extensions = jsonDoc.meshes[meshIndex].extensions || {};
    jsonDoc.meshes[meshIndex].extensions.NEEDLE_progressive = {
      guid: lodInfo.guid,
      lods: lodInfo.lods,
      density: lodInfo.density,
    };
  }
  meshIndex++;
}

// Add extension to textures
jsonDoc.textures = jsonDoc.textures || [];
let textureIndex = 0;
for (const texture of baseDoc.getRoot().listTextures()) {
  const lodInfo = textureLODs.get(document.getRoot().listTextures()[textureIndex]);
  if (lodInfo) {
    jsonDoc.textures[textureIndex].extensions = jsonDoc.textures[textureIndex].extensions || {};
    jsonDoc.textures[textureIndex].extensions.NEEDLE_progressive = {
      guid: lodInfo.guid,
      lods: lodInfo.lods,
    };
  }
  textureIndex++;
}

// Add to extensionsUsed
jsonDoc.extensionsUsed = jsonDoc.extensionsUsed || [];
if (!jsonDoc.extensionsUsed.includes('NEEDLE_progressive')) {
  jsonDoc.extensionsUsed.push('NEEDLE_progressive');
}

// Save metadata for reference
const jsonMetadata = JSON.stringify(jsonDoc, null, 2);
fs.writeFileSync(path.join(OUTPUT_DIR, 'progressive_metadata.json'), jsonMetadata);

// Rebuild GLB with modified JSON
const newJsonString = JSON.stringify(jsonDoc);
const newJsonBuffer = Buffer.from(newJsonString);
const newJsonLength = newJsonBuffer.length;
const padding = (4 - (newJsonLength % 4)) % 4;
const paddedJsonBuffer = Buffer.concat([newJsonBuffer, Buffer.alloc(padding, 0x20)]);

// Get binary chunk
const binaryChunkStart = jsonChunkEnd + 8;
const binaryChunkLength = glbBuffer.readUInt32LE(jsonChunkEnd);
const binaryChunk = glbBuffer.slice(binaryChunkStart, binaryChunkStart + binaryChunkLength);

// Build new GLB
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546C67, 0); // magic: 'glTF'
header.writeUInt32LE(2, 4); // version
header.writeUInt32LE(12 + 8 + paddedJsonBuffer.length + 8 + binaryChunk.length, 8); // total length

const jsonChunkHeader = Buffer.alloc(8);
jsonChunkHeader.writeUInt32LE(paddedJsonBuffer.length, 0);
jsonChunkHeader.writeUInt32LE(0x4E4F534A, 4); // 'JSON'

const binaryChunkHeader = Buffer.alloc(8);
binaryChunkHeader.writeUInt32LE(binaryChunk.length, 0);
binaryChunkHeader.writeUInt32LE(0x004E4942, 4); // 'BIN\0'

const finalGlb = Buffer.concat([
  header,
  jsonChunkHeader,
  paddedJsonBuffer,
  binaryChunkHeader,
  binaryChunk
]);

fs.writeFileSync(OUTPUT_FILE, finalGlb);

const stats = fs.statSync(OUTPUT_FILE);
console.log(`\n✅ Progressive glTF created!`);
console.log(`   Base file: ${OUTPUT_FILE} (${(stats.size / 1024).toFixed(2)} KB)`);
console.log(`   LOD files: ${LODS_DIR}`);
console.log(`   Total mesh LODs: ${meshLODs.size * MESH_LOD_RATIOS.length}`);
console.log(`   Total texture LODs: ${textureLODs.size * TEXTURE_LOD_SIZES.length}`);
console.log(`\n📝 Metadata saved to: progressive_metadata.json`);
console.log(`\n🎯 Next steps:`);
console.log(`   1. Run: npm run inspect`);
console.log(`   2. Run: npm run serve`);
console.log(`   3. Open: http://localhost:3000`);
