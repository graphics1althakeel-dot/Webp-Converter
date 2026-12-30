import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 4173;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const requestHandler = (req, res) => {
  const rawUrl = (req.url || '/').split('?')[0];
  const decodedPath = decodeURIComponent(rawUrl === '/' ? '/index.html' : rawUrl);
  const safePath = path.normalize(path.join(ROOT_DIR, decodedPath));

  // Prevent directory traversal outside ROOT_DIR
  if (!safePath.startsWith(ROOT_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(safePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(safePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
};

const ipv4Server = http.createServer(requestHandler);
ipv4Server.listen(PORT, '127.0.0.1', () => {
  console.log(`Category WebP Studio running at http://localhost:${PORT}`);
});

const ipv6Server = http.createServer(requestHandler);
ipv6Server.on('error', () => {
  // Ignore if IPv6 loopback is unavailable on host
});
ipv6Server.listen(PORT, '::1');
