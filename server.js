#!/usr/bin/env node
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3001;

// Enable CORS for all routes
app.use(cors());

// Serve static files from output directory
app.use('/output', express.static(path.join(__dirname, 'output')));

// Serve static files from root (for HTML files)
app.use(express.static(__dirname));

// Serve the viewer HTML
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'viewer.html'));
});

// API endpoint to list available models
app.get('/api/models', (req, res) => {
  res.json({
    models: [
      {
        name: 'Wooden Sofa (Progressive)',
        path: '/output/wooden_sofa_progressive.glb',
        type: 'progressive'
      }
    ]
  });
});

app.listen(PORT, () => {
  console.log(`\n🚀 Progressive glTF Server running!`);
  console.log(`\n   📂 Serving files from: ${path.join(__dirname, 'output')}`);
  console.log(`   🌐 Open: http://localhost:${PORT}`);
  console.log(`\n   Press Ctrl+C to stop\n`);
});
