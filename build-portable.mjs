import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const STUDIO_DIR = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(STUDIO_DIR, '..');

const htmlRaw = fs.readFileSync(path.join(STUDIO_DIR, 'index.html'), 'utf8');
const cssRaw = fs.readFileSync(path.join(STUDIO_DIR, 'styles.css'), 'utf8');
const zipJsRaw = fs.readFileSync(path.join(STUDIO_DIR, 'zip.js'), 'utf8');
const appJsRaw = fs.readFileSync(path.join(STUDIO_DIR, 'app.js'), 'utf8');
const iconSvgRaw = fs.readFileSync(path.join(STUDIO_DIR, 'icons', 'icon.svg'), 'utf8');

const svgDataUri = `data:image/svg+xml;base64,${Buffer.from(iconSvgRaw, 'utf8').toString('base64')}`;

// Transform ES modules into a single self-contained classic script safe for file:// double-click execution
const cleanZipJs = zipJsRaw
  .replace(/^\s*export\s+(async\s+function|function|const|let)\s+/gm, '$1 ');

const cleanAppJs = appJsRaw
  .replace(/^\s*import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
  .replace(/^\s*export\s+(async\s+function|function|const|let)\s+/gm, '$1 ');

const bundledScript = `(() => {\n'use strict';\n\n/* === zip.js === */\n${cleanZipJs}\n\n/* === app.js === */\n${cleanAppJs}\n})();`;

// Syntax-check bundled JS with Node's VM compiler before writing
new vm.Script(bundledScript, { filename: 'Category-WebP-Studio.inline.js' });

let portableHtml = htmlRaw;

// Remove PWA manifest & PNG icon links (not applicable on file://), inline SVG data URI icon
portableHtml = portableHtml
  .replace(/^\s*<link\s+rel="manifest"[^>]*>\r?\n?/gm, '')
  .replace(/^\s*<link\s+rel="icon"\s+type="image\/png"[^>]*>\r?\n?/gm, '')
  .replace(/^\s*<link\s+rel="apple-touch-icon"[^>]*>\r?\n?/gm, '')
  .replace(
    /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="[^"]*"\s*\/?>/,
    () => `<link rel="icon" type="image/svg+xml" href="${svgDataUri}" />`
  );

// Inline CSS (using callback function to prevent $ replacement token interpretation)
portableHtml = portableHtml.replace(
  /<link\s+rel="stylesheet"\s+href="\.\/styles\.css"\s*\/?>/,
  () => `<style>\n${cssRaw}\n</style>`
);

// Inline bundled JavaScript (classic script — works directly over file:// with zero CORS module errors)
portableHtml = portableHtml.replace(
  /<script\s+type="module"\s+src="\.\/app\.js"><\/script>/,
  () => `<script>\n${bundledScript.replace(/<\/script/gi, '<\\/script')}\n</script>`
);

// Sanity-check no leftover relative asset references remain
if (portableHtml.includes('./styles.css') || portableHtml.includes('./app.js') || portableHtml.includes('./manifest.webmanifest')) {
  throw new Error('Portable HTML still contains un-inlined local asset references.');
}

// Write to workspace portable/Category-WebP-Studio.html AND category-webp-studio/portable/Category-WebP-Studio.html
const outputTargets = [
  path.join(WORKSPACE_ROOT, 'portable', 'Category-WebP-Studio.html'),
  path.join(STUDIO_DIR, 'portable', 'Category-WebP-Studio.html'),
];

for (const outPath of outputTargets) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, portableHtml, 'utf8');
  const sizeKb = (Buffer.byteLength(portableHtml, 'utf8') / 1024).toFixed(1);
  console.log(`Built portable app (${sizeKb} KB): ${outPath}`);
}
