import { createZipBlob } from './zip.js';

// Strict < 200 KB cap: 199,000 bytes is strictly under 200 KB in BOTH
// decimal KB (200,000 bytes) and binary KiB (204,800 bytes).
const MAX_WEBP_BYTES = 199_000;
const STORAGE_API_KEY = 'category_webp_studio_gemini_api_key';
const DEFAULT_PADDING_PCT = 10;
const GEMINI_MODEL = 'gemini-2.5-flash';
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif']);
const ALLOWED_EXT_REGEX = /\.(png|jpe?g|webp|avif)$/i;

// Open-source client-side background removal (@imgly/background-removal) with multi-CDN fallback
const IMGLY_VERSION = '1.7.0';
const IMGLY_ESM_CDNS = [
  `https://esm.sh/@imgly/background-removal@${IMGLY_VERSION}`,
  `https://cdn.jsdelivr.net/npm/@imgly/background-removal@${IMGLY_VERSION}/+esm`,
  `https://esm.run/@imgly/background-removal@${IMGLY_VERSION}`,
];
const IMGLY_MODEL_PUBLIC_PATHS = [
  undefined, // Official staticimgly.com CDN matching 1.7.0
  `https://cdn.jsdelivr.net/npm/@imgly/background-removal-data@${IMGLY_VERSION}/dist/`,
  `https://unpkg.com/@imgly/background-removal-data@${IMGLY_VERSION}/dist/`,
];

// State
const state = {
  items: [],
  canvasSize: 1000,
  autoBgRemove: false,             // Default OFF so already-transparent PNGs stay untouched
  autoTrim: true,
  paddingPct: DEFAULT_PADDING_PCT, // 0 to 25 (default 10% safe margin)
  previewBg: 'checkerboard',       // 'checkerboard' | 'white' | 'cream' | 'dark'
  apiKey: '',
  nextId: 1,
  reprocessGeneration: 0,
  deferredInstallPrompt: null,
};

// Concurrency limiter utility
class AsyncQueue {
  constructor(concurrency = 3) {
    this.concurrency = concurrency;
    this.running = 0;
    this.queue = [];
  }

  enqueue(taskFn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ taskFn, resolve, reject });
      this.pump();
    });
  }

  pump() {
    while (this.running < this.concurrency && this.queue.length > 0) {
      const { taskFn, resolve, reject } = this.queue.shift();
      this.running++;
      Promise.resolve()
        .then(taskFn)
        .then(resolve, reject)
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
}

const aiQueue = new AsyncQueue(3);
// Serialize heavy WASM/ONNX inference 1 image at a time to keep memory low & UI responsive
const bgRemovalQueue = new AsyncQueue(1);

// DOM References
const dom = {
  windowDropOverlay: document.getElementById('windowDropOverlay'),
  installPwaBtn: document.getElementById('installPwaBtn'),
  canvasSizeSelect: document.getElementById('canvasSizeSelect'),
  autoBgRemoveLabel: document.getElementById('autoBgRemoveLabel'),
  autoBgRemoveCheckbox: document.getElementById('autoBgRemoveCheckbox'),
  autoBgRemoveStatePill: document.getElementById('autoBgRemoveStatePill'),
  autoTrimCheckbox: document.getElementById('autoTrimCheckbox'),
  paddingRangeInput: document.getElementById('paddingRangeInput'),
  paddingValueBtn: document.getElementById('paddingValueBtn'),
  bgSwatchBtns: Array.from(document.querySelectorAll('.bg-swatch')),
  graphicSafeFrame: document.querySelector('.graphic-safe-frame'),
  dropzoneBgIcon: document.getElementById('dropzoneBgIcon'),
  dropzoneBgHint: document.getElementById('dropzoneBgHint'),
  dropzoneTrimHint: document.getElementById('dropzoneTrimHint'),
  apiKeyForm: document.getElementById('apiKeyForm'),
  apiStatusBadge: document.getElementById('apiStatusBadge'),
  apiStatusText: document.getElementById('apiStatusText'),
  geminiApiKeyInput: document.getElementById('geminiApiKeyInput'),
  toggleKeyVisibilityBtn: document.getElementById('toggleKeyVisibilityBtn'),
  eyeIconOpen: document.getElementById('eyeIconOpen'),
  eyeIconClosed: document.getElementById('eyeIconClosed'),
  clearApiKeyBtn: document.getElementById('clearApiKeyBtn'),
  fileInput: document.getElementById('fileInput'),
  emptyDropzoneSection: document.getElementById('emptyDropzoneSection'),
  dropzone: document.getElementById('dropzone'),
  dropzoneAiHint: document.getElementById('dropzoneAiHint'),
  batchWorkspaceSection: document.getElementById('batchWorkspaceSection'),
  batchCountText: document.getElementById('batchCountText'),
  batchSizeText: document.getElementById('batchSizeText'),
  batchComplianceBadge: document.getElementById('batchComplianceBadge'),
  addMoreBtn: document.getElementById('addMoreBtn'),
  rerunAiAllBtn: document.getElementById('rerunAiAllBtn'),
  clearAllBtn: document.getElementById('clearAllBtn'),
  mainDownloadBtn: document.getElementById('mainDownloadBtn'),
  mainDownloadIcon: document.getElementById('mainDownloadIcon'),
  mainDownloadLabel: document.getElementById('mainDownloadLabel'),
  cardsGrid: document.getElementById('cardsGrid'),
  appendDropStrip: document.getElementById('appendDropStrip'),
  toastContainer: document.getElementById('toastContainer'),
};

// SVG Icons
const ICONS = {
  downloadSingle: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  downloadZip: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  sparkle: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"/></svg>`,
  cutout: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="4 3"/><circle cx="12" cy="12" r="4"/></svg>`,
  revert: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`,
  layers: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
};

/* ============================================================================
   Formatting & Slug Utilities
   ============================================================================ */

export function sanitizeSlug(raw, fallback = 'category-image') {
  if (!raw || typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .replace(/\.(webp|png|jpe?g|gif|avif|bmp)$/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’‘`"]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function cleanOriginalFilenameToSlug(filename) {
  if (!filename) return 'category-image';
  const withoutExt = filename.replace(/\.[^.]+$/, '');
  const withoutCopyTag = withoutExt
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/\s*-\s*copy\s*$/i, '');
  return sanitizeSlug(withoutCopyTag, 'category-image');
}

function formatKilobytes(bytes) {
  if (!bytes || bytes <= 0) return '0 KB';
  const kb = bytes / 1024;
  if (kb < 1) return `${kb.toFixed(2)} KB`;
  if (kb < 10) return `${kb.toFixed(1)} KB`;
  return `${Math.ceil(kb)} KB`;
}

function formatOriginalSize(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return formatKilobytes(bytes);
}

/**
 * Recomputes unique slugs across all items in workspace order.
 * Appends -2, -3, ... ONLY when two or more images share the exact same base slug.
 */
function recomputeUniqueSlugs() {
  const used = new Set();

  for (const item of state.items) {
    const base = sanitizeSlug(item.baseSlug, 'category-image');
    item.baseSlug = base;

    if (!used.has(base)) {
      item.slug = base;
      used.add(base);
    } else {
      let counter = 2;
      while (used.has(`${base}-${counter}`)) {
        counter++;
      }
      item.slug = `${base}-${counter}`;
      used.add(item.slug);
    }

    const inputEl = document.querySelector(`.filename-input[data-id="${item.id}"]`);
    if (inputEl && document.activeElement !== inputEl) {
      inputEl.value = item.slug;
    }
  }
}

/* ============================================================================
   Toast Notifications
   ============================================================================ */

function showToast(message, type = 'info', durationMs = 3400) {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  dom.toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(6px)';
    toast.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, durationMs);
}

/* ============================================================================
   Client-Side Background Removal (@imgly/background-removal with CDN Fallback)
   ============================================================================ */

let cachedRemoveBgFnPromise = null;

async function getImglyRemoveBackgroundFn() {
  if (!cachedRemoveBgFnPromise) {
    cachedRemoveBgFnPromise = (async () => {
      let lastErr = null;
      for (const cdnUrl of IMGLY_ESM_CDNS) {
        try {
          const mod = await import(cdnUrl);
          const fn = mod?.removeBackground || mod?.default;
          if (typeof fn === 'function') {
            return fn;
          }
        } catch (err) {
          lastErr = err;
          console.warn(`[BG Removal] CDN failed (${cdnUrl}), trying fallback...`, err);
        }
      }
      cachedRemoveBgFnPromise = null;
      throw lastErr || new Error('Could not load @imgly/background-removal from CDNs.');
    })();
  }
  return cachedRemoveBgFnPromise;
}

/**
 * Transcodes AVIF inputs to a full-resolution lossless PNG Blob so @imgly/background-removal
 * always receives a universally supported MIME type across main-thread and worker decoders.
 */
async function ensureBgRemovalCompatibleBlob(sourceBlob) {
  const mime = (sourceBlob.type || '').toLowerCase();
  const isAvif = mime === 'image/avif' || /\.avif$/i.test(sourceBlob.name || '');
  if (!isAvif) return sourceBlob;

  const decoded = await decodeImageSource(sourceBlob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = decoded.width;
    canvas.height = decoded.height;
    const ctx = canvas.getContext('2d', { alpha: true });
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(decoded.source, 0, 0);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (pngBlob) => {
          if (!pngBlob) {
            reject(new Error('Could not convert AVIF to PNG for background removal.'));
            return;
          }
          resolve(pngBlob);
        },
        'image/png',
        1
      );
    });
  } finally {
    decoded.dispose();
  }
}

/**
 * Runs client-side IS-Net matting on sourceBlob before Auto-Trim & 1:1 canvas placement.
 * Outputs a lossless PNG foreground Blob preserving fine edges, product logos, and exact proportions.
 */
async function removeBackgroundClientSide(sourceBlob, onProgress) {
  const inputBlob = await ensureBgRemovalCompatibleBlob(sourceBlob);
  const removeBgFn = await getImglyRemoveBackgroundFn();
  const isFileProtocol = location.protocol === 'file:';

  let lastErr = null;
  for (const publicPath of IMGLY_MODEL_PUBLIC_PATHS) {
    // Try worker proxy on http(s), fallback to main thread on file:// or if worker init fails
    const workerModes = isFileProtocol ? [false] : [true, false];

    for (const useWorker of workerModes) {
      try {
        let lastProgressEmit = 0;
        const config = {
          proxyToWorker: useWorker,
          output: {
            format: 'image/png',
            quality: 1,
            type: 'foreground',
          },
          progress: (key, current, total) => {
            const now = Date.now();
            if (now - lastProgressEmit < 120) return;
            lastProgressEmit = now;
            if (typeof onProgress === 'function') {
              if (total > 0 && current < total) {
                const pct = Math.min(99, Math.max(1, Math.round((current / total) * 100)));
                const isModelFetch = /fetch|download|model|wasm|onnx/i.test(String(key));
                onProgress(isModelFetch ? `Loading AI ${pct}%...` : `Removing BG ${pct}%...`);
              } else {
                onProgress('Removing BG...');
              }
            }
          },
        };
        if (publicPath) {
          config.publicPath = publicPath;
        }

        const cutoutPngBlob = await removeBgFn(inputBlob, config);
        if (cutoutPngBlob && cutoutPngBlob.size > 0) {
          return cutoutPngBlob;
        }
      } catch (err) {
        lastErr = err;
        console.warn(
          `[BG Removal] Attempt failed (publicPath=${publicPath || 'default'}, worker=${useWorker}):`,
          err
        );
      }
    }
  }

  throw lastErr || new Error('Background removal failed.');
}

/* ============================================================================
   Image Decoding, Smart Auto-Trim, Uniform Safe Padding & <200KB WebP Loop
   ============================================================================ */

async function decodeImageSource(blobOrFile) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blobOrFile);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close(),
      };
    } catch {
      // Fall through to HTMLImageElement fallback
    }
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          dispose: () => {},
        });
      };
      img.onerror = () => reject(new Error('Could not decode image.'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Could not read image.'));
    reader.readAsDataURL(blobOrFile);
  });
}

/**
 * Detects the tight bounding box of non-transparent product pixels,
 * ignoring near-zero alpha dust (<= 4/255) and preserving a 2px feathered edge guard.
 */
function detectTrimBounds(decoded) {
  const { source, width: srcW, height: srcH } = decoded;
  if (!srcW || !srcH) {
    return { sx: 0, sy: 0, sw: 1, sh: 1, trimmed: false };
  }

  const MAX_SCAN_DIM = 1600;
  const scanScale = Math.min(1, MAX_SCAN_DIM / Math.max(srcW, srcH));
  const scanW = Math.max(1, Math.round(srcW * scanScale));
  const scanH = Math.max(1, Math.round(srcH * scanScale));

  const scanCanvas = document.createElement('canvas');
  scanCanvas.width = scanW;
  scanCanvas.height = scanH;
  const ctx = scanCanvas.getContext('2d', { alpha: true, willReadFrequently: true });
  ctx.clearRect(0, 0, scanW, scanH);
  ctx.drawImage(source, 0, 0, scanW, scanH);

  const { data } = ctx.getImageData(0, 0, scanW, scanH);
  const ALPHA_THRESHOLD = 4;

  let minX = scanW;
  let minY = scanH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < scanH; y++) {
    const rowOffset = y * scanW * 4;
    for (let x = 0; x < scanW; x++) {
      if (data[rowOffset + x * 4 + 3] > ALPHA_THRESHOLD) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { sx: 0, sy: 0, sw: srcW, sh: srcH, trimmed: false };
  }

  const invScale = 1 / scanScale;
  const guardPx = Math.ceil(2 * invScale);
  const sx = Math.max(0, Math.floor(minX * invScale) - guardPx);
  const sy = Math.max(0, Math.floor(minY * invScale) - guardPx);
  const ex = Math.min(srcW, Math.ceil((maxX + 1) * invScale) + guardPx);
  const ey = Math.min(srcH, Math.ceil((maxY + 1) * invScale) + guardPx);
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);

  const trimmed = (srcW - sw) > Math.max(4, srcW * 0.01) || (srcH - sh) > Math.max(4, srcH * 0.01);
  return { sx, sy, sw, sh, trimmed };
}

/**
 * Draws the (optionally BG-removed & auto-trimmed) product centered on a 1:1 square canvas
 * inside the uniform safe padding margin (0% to 25% per side), preserving full alpha transparency.
 */
function renderCenteredTransparentSquare(decoded, squareSize, activeBounds, paddingPct) {
  const canvas = document.createElement('canvas');
  canvas.width = squareSize;
  canvas.height = squareSize;

  const ctx = canvas.getContext('2d', { alpha: true });
  // Strictly preserve full alpha transparency — never fill any solid color
  ctx.clearRect(0, 0, squareSize, squareSize);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const sx = activeBounds ? activeBounds.sx : 0;
  const sy = activeBounds ? activeBounds.sy : 0;
  const sw = activeBounds ? activeBounds.sw : decoded.width;
  const sh = activeBounds ? activeBounds.sh : decoded.height;

  const clampedPct = Math.min(25, Math.max(0, Number(paddingPct) || 0));
  const padPx = Math.round(squareSize * (clampedPct / 100));
  const innerSize = Math.max(1, squareSize - padPx * 2);

  const scale = Math.min(innerSize / sw, innerSize / sh);
  const drawW = Math.max(1, Math.round(sw * scale));
  const drawH = Math.max(1, Math.round(sh * scale));
  const offsetX = Math.round((squareSize - drawW) / 2);
  const offsetY = Math.round((squareSize - drawH) / 2);

  ctx.drawImage(decoded.source, sx, sy, sw, sh, offsetX, offsetY, drawW, drawH);
  return canvas;
}

function canvasToWebPBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('WebP encoding failed in this browser.'));
          return;
        }
        resolve(blob);
      },
      'image/webp',
      quality
    );
  });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode image for AI request.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Automatic compression loop:
 * 1. Renders onto 1:1 transparent canvas (targetSize × targetSize) with auto-trim & uniform safe padding.
 * 2. Starts at quality 0.90 and adjusts downward, refining with binary search for peak sharpness.
 * 3. Slightly scales dimensions downward ONLY if quality reduction alone stays over 200 KB.
 * Guarantees output blob.size <= MAX_WEBP_BYTES (< 200 KB) with alpha transparency intact.
 */
async function compressToSquareWebPUnder200KB(decoded, targetSize, activeBounds, paddingPct) {
  const mainCanvas = renderCenteredTransparentSquare(decoded, targetSize, activeBounds, paddingPct);

  const initialBlob = await canvasToWebPBlob(mainCanvas, 0.90);
  if (initialBlob.size <= MAX_WEBP_BYTES) {
    return {
      blob: initialBlob,
      outputDim: targetSize,
      qualityUsed: 0.90,
    };
  }

  let prevHighQ = 0.90;
  const qualitySteps = [0.84, 0.78, 0.72, 0.66, 0.60, 0.54, 0.48];

  for (const q of qualitySteps) {
    const candidate = await canvasToWebPBlob(mainCanvas, q);
    if (candidate.size <= MAX_WEBP_BYTES) {
      let bestBlob = candidate;
      let bestQ = q;
      let low = q;
      let high = prevHighQ;

      for (let step = 0; step < 2; step++) {
        const mid = Number(((low + high) / 2).toFixed(3));
        const midBlob = await canvasToWebPBlob(mainCanvas, mid);
        if (midBlob.size <= MAX_WEBP_BYTES) {
          bestBlob = midBlob;
          bestQ = mid;
          low = mid;
        } else {
          high = mid;
        }
      }

      return {
        blob: bestBlob,
        outputDim: targetSize,
        qualityUsed: Number(bestQ.toFixed(2)),
      };
    }
    prevHighQ = q;
  }

  const scaleFactors = [0.92, 0.85, 0.78, 0.70, 0.62, 0.54, 0.46, 0.38, 0.30];
  const fallbackQualities = [0.82, 0.72, 0.62, 0.52, 0.42];

  for (const factor of scaleFactors) {
    const scaledDim = Math.max(240, Math.round(targetSize * factor));
    const scaledCanvas = renderCenteredTransparentSquare(decoded, scaledDim, activeBounds, paddingPct);
    let upperQ = 0.90;

    for (const q of fallbackQualities) {
      const candidate = await canvasToWebPBlob(scaledCanvas, q);
      if (candidate.size <= MAX_WEBP_BYTES) {
        let bestBlob = candidate;
        let bestQ = q;
        if (q < 0.82) {
          const mid = Number(((q + upperQ) / 2).toFixed(2));
          const midBlob = await canvasToWebPBlob(scaledCanvas, mid);
          if (midBlob.size <= MAX_WEBP_BYTES) {
            bestBlob = midBlob;
            bestQ = mid;
          }
        }
        return {
          blob: bestBlob,
          outputDim: scaledDim,
          qualityUsed: bestQ,
        };
      }
      upperQ = q;
    }
  }

  for (let dim = 240; dim >= 120; dim -= 40) {
    const emergencyCanvas = renderCenteredTransparentSquare(decoded, dim, activeBounds, paddingPct);
    for (let q = 0.35; q >= 0.05; q -= 0.1) {
      const emergencyBlob = await canvasToWebPBlob(emergencyCanvas, Number(q.toFixed(2)));
      if (emergencyBlob.size <= MAX_WEBP_BYTES) {
        return {
          blob: emergencyBlob,
          outputDim: dim,
          qualityUsed: Number(q.toFixed(2)),
        };
      }
    }
  }

  const finalCanvas = renderCenteredTransparentSquare(decoded, 100, activeBounds, paddingPct);
  const finalBlob = await canvasToWebPBlob(finalCanvas, 0.1);
  return { blob: finalBlob, outputDim: 100, qualityUsed: 0.1 };
}

async function createAiThumbnailBase64(decoded, trimBounds) {
  const thumbCanvas = renderCenteredTransparentSquare(decoded, 512, trimBounds, 6);
  const thumbBlob = await canvasToWebPBlob(thumbCanvas, 0.78);
  return blobToBase64(thumbBlob);
}

/* ============================================================================
   Gemini Vision (gemini-2.5-flash) Smart Category Naming
   ============================================================================ */

async function requestGeminiCategorySlug(base64WebP, apiKey) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const promptText =
    'You are an e-commerce merchandising specialist. Identify the product or product group in this image and output ONLY a short, simple e-commerce category filename in lowercase kebab-case (1 to 3 words, max 4 words). ' +
    'Examples: mens-fashion, kitchen-appliances, wireless-audio, kids-toys, laundry-care, christmas-decorations, groceries, coffee. ' +
    'Do NOT include file extensions, quotes, markdown, brand names unless essential, or explanations. Output ONLY the kebab-case slug.';

  const buildBody = (includeThinkingConfig) => {
    const generationConfig = {
      temperature: 0.2,
      maxOutputTokens: 120,
    };
    if (includeThinkingConfig) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    return JSON.stringify({
      contents: [
        {
          parts: [
            { text: promptText },
            {
              inline_data: {
                mime_type: 'image/webp',
                data: base64WebP,
              },
            },
          ],
        },
      ],
      generationConfig,
    });
  };

  let lastError = null;
  let useThinkingZero = true;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: buildBody(useThinkingZero),
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        const errMsg = errData?.error?.message || `HTTP ${response.status}`;

        if (response.status === 400 && useThinkingZero && /thinking/i.test(errMsg)) {
          useThinkingZero = false;
          continue;
        }

        if ((response.status === 429 || response.status >= 500) && attempt < 3) {
          await new Promise((r) => setTimeout(r, 1100 * attempt));
          continue;
        }

        throw new Error(errMsg);
      }

      const data = await response.json();
      const rawText = (data?.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join(' ')
        .trim();

      const firstLine = rawText.split(/[\r\n]+/)[0] || '';
      let slug = sanitizeSlug(firstLine, '');

      if (slug) {
        const parts = slug.split('-').filter(Boolean);
        if (parts.length > 4) {
          slug = parts.slice(0, 4).join('-');
        }
      }

      if (!slug) {
        throw new Error('Empty category response from Gemini.');
      }

      return slug;
    } catch (err) {
      lastError = err;
      if (attempt < 3 && /network|fetch/i.test(String(err?.message))) {
        await new Promise((r) => setTimeout(r, 900 * attempt));
        continue;
      }
      break;
    }
  }

  throw lastError || new Error('Gemini Vision request failed.');
}

async function runAiNamingForItem(item, { forceOverwriteManual = false } = {}) {
  if (!state.apiKey || !item.aiThumbBase64) return;
  if (item.manualLocked && !forceOverwriteManual) return;

  item.namingSource = 'loading';
  updateCardNamingBadge(item);

  try {
    const aiSlug = await aiQueue.enqueue(() =>
      requestGeminiCategorySlug(item.aiThumbBase64, state.apiKey)
    );

    const stillExists = state.items.some((it) => it.id === item.id);
    if (!stillExists) return;
    if (item.manualLocked && !forceOverwriteManual) {
      item.namingSource = 'edited';
      updateCardNamingBadge(item);
      return;
    }

    item.manualLocked = false;
    item.baseSlug = aiSlug;
    item.namingSource = 'ai';
    recomputeUniqueSlugs();
    updateCardNamingBadge(item);
    updateWorkspaceToolbar();
  } catch (err) {
    const stillExists = state.items.some((it) => it.id === item.id);
    if (!stillExists) return;

    item.namingSource = item.manualLocked ? 'edited' : 'fallback';
    recomputeUniqueSlugs();
    updateCardNamingBadge(item);
    console.warn('[Gemini Vision Error]', err);
    showToast(`AI naming fallback: ${err.message || 'Check Gemini API key'}`, 'warn');
  }
}

/* ============================================================================
   DOM Rendering & Card Lifecycle
   ============================================================================ */

function createCardElement(item) {
  const card = document.createElement('article');
  card.className = 'image-card';
  card.dataset.id = item.id;

  card.innerHTML = `
    <div class="card-preview-box preview-surface">
      <div class="card-loading-state" data-role="loading">
        <div class="spinner"></div>
        <span data-role="loading-label">Trimming &amp; optimizing...</span>
      </div>
      <img class="card-preview-img hidden" data-role="preview-img" alt="1:1 transparent WebP preview" />

      <div class="card-top-badges">
        <span class="dim-badge" data-role="dim-badge">${state.canvasSize}×${state.canvasSize}</span>
        <span class="size-badge compressing" data-role="size-badge">Compressing...</span>
      </div>

      <span class="card-trim-pill hidden" data-role="trim-pill">Auto-trimmed</span>

      <div class="card-quick-actions">
        <button
          type="button"
          class="card-action-btn"
          data-action="download-single"
          title="Download this .webp image (transparent)"
          aria-label="Download individual WebP"
          disabled
        >
          ${ICONS.downloadSingle}
        </button>
        <button
          type="button"
          class="card-action-btn remove-btn"
          data-action="remove"
          title="Remove image"
          aria-label="Remove image"
        >
          ${ICONS.trash}
        </button>
      </div>
    </div>

    <div class="card-body">
      <div class="bg-status-row">
        <span class="bg-status-pill kept" data-role="bg-status-pill">
          ${ICONS.layers}
          <span>Kept Alpha</span>
        </span>
        <button
          type="button"
          class="bg-card-action-btn"
          data-action="toggle-bg"
          title="Remove background on this image"
        >
          ${ICONS.cutout}
          <span>Remove BG</span>
        </button>
      </div>

      <div class="source-meta-row">
        <span class="source-name" title="${escapeHtml(item.originalName)}">${escapeHtml(item.originalName)}</span>
        <span class="savings-text" data-role="savings-text">${formatOriginalSize(item.originalSize)}</span>
      </div>

      <div class="filename-field-group">
        <div class="filename-label-row">
          <label class="filename-label" for="slug-input-${item.id}">Category Filename</label>
          <span class="naming-tag fallback" data-role="naming-tag">Fallback</span>
        </div>

        <div class="filename-input-box">
          <input
            type="text"
            id="slug-input-${item.id}"
            class="filename-input"
            data-id="${item.id}"
            value="${escapeHtml(item.slug)}"
            spellcheck="false"
            autocomplete="off"
            aria-label="Editable category WebP filename"
          />
          <button
            type="button"
            class="ai-regen-btn ${state.apiKey ? '' : 'hidden'}"
            data-action="regen-ai"
            title="Generate category name with Gemini Vision"
            aria-label="Regenerate AI filename"
          >
            ${ICONS.sparkle}
          </button>
          <span class="ext-addon">.webp</span>
        </div>
      </div>
    </div>
  `;

  const inputEl = card.querySelector('.filename-input');
  const singleDownloadBtn = card.querySelector('[data-action="download-single"]');
  const removeBtn = card.querySelector('[data-action="remove"]');
  const regenAiBtn = card.querySelector('[data-action="regen-ai"]');
  const toggleBgBtn = card.querySelector('[data-action="toggle-bg"]');

  inputEl.addEventListener('input', () => {
    item.manualLocked = true;
    item.namingSource = 'edited';
    updateCardNamingBadge(item);
  });

  const commitManualSlugEdit = () => {
    const cleaned = sanitizeSlug(inputEl.value, cleanOriginalFilenameToSlug(item.originalName));
    item.baseSlug = cleaned;
    recomputeUniqueSlugs();
    inputEl.value = item.slug;
    updateWorkspaceToolbar();
  };

  inputEl.addEventListener('blur', commitManualSlugEdit);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitManualSlugEdit();
      inputEl.blur();
    }
  });

  singleDownloadBtn.addEventListener('click', () => {
    if (!item.webpBlob || item.compressing) return;
    recomputeUniqueSlugs();
    triggerBlobDownload(item.webpBlob, `${item.slug}.webp`);
  });

  removeBtn.addEventListener('click', () => {
    removeItem(item.id);
  });

  regenAiBtn.addEventListener('click', () => {
    if (!state.apiKey) {
      showToast('Paste and save your Gemini API Key in the top bar first.', 'warn');
      dom.geminiApiKeyInput.focus();
      return;
    }
    runAiNamingForItem(item, { forceOverwriteManual: true });
  });

  toggleBgBtn.addEventListener('click', () => {
    if (item.compressing || item.bgState === 'removing') return;
    if (item.bgState === 'removed') {
      revertSingleItemToOriginal(item);
    } else {
      applyBgRemovalToItem(item);
    }
  });

  updateCardBgStatusUI(item);
  return card;
}

function getActiveSourceAndBounds(item) {
  if (item.bgState === 'removed' && item.bgRemovedBlob) {
    return {
      sourceBlob: item.bgRemovedBlob,
      trimBounds: item.bgRemovedTrimBounds,
      setTrimBounds: (b) => {
        item.bgRemovedTrimBounds = b;
      },
    };
  }
  return {
    sourceBlob: item.file,
    trimBounds: item.originalTrimBounds,
    setTrimBounds: (b) => {
      item.originalTrimBounds = b;
    },
  };
}

function updateCardBgStatusUI(item) {
  const card = dom.cardsGrid.querySelector(`.image-card[data-id="${item.id}"]`);
  if (!card) return;

  const pillEl = card.querySelector('[data-role="bg-status-pill"]');
  const actionBtn = card.querySelector('[data-action="toggle-bg"]');
  const loadingEl = card.querySelector('[data-role="loading"]');
  const loadingLabel = card.querySelector('[data-role="loading-label"]');

  if (item.bgState === 'removing') {
    const label = item.bgProgressText || 'Removing BG...';
    if (pillEl) {
      pillEl.className = 'bg-status-pill removing';
      pillEl.innerHTML = `<span class="spinner spinner-xs"></span><span>${escapeHtml(label)}</span>`;
    }
    if (actionBtn) {
      actionBtn.className = 'bg-card-action-btn';
      actionBtn.disabled = true;
      actionBtn.innerHTML = `<span>Working...</span>`;
    }
    if (loadingEl) loadingEl.classList.remove('hidden');
    if (loadingLabel) loadingLabel.textContent = label;
  } else if (item.bgState === 'removed') {
    if (pillEl) {
      pillEl.className = 'bg-status-pill removed';
      pillEl.innerHTML = `${ICONS.check}<span>BG Removed</span>`;
    }
    if (actionBtn) {
      actionBtn.className = 'bg-card-action-btn revert-mode';
      actionBtn.disabled = item.compressing;
      actionBtn.title = 'Revert this image to original untouched pixels';
      actionBtn.innerHTML = `${ICONS.revert}<span>Revert</span>`;
    }
  } else {
    if (pillEl) {
      pillEl.className = 'bg-status-pill kept';
      pillEl.innerHTML = `${ICONS.layers}<span>Kept Alpha</span>`;
    }
    if (actionBtn) {
      actionBtn.className = 'bg-card-action-btn';
      actionBtn.disabled = item.compressing;
      actionBtn.title = 'Remove background on this image (@imgly/background-removal)';
      actionBtn.innerHTML = `${ICONS.cutout}<span>Remove BG</span>`;
    }
  }
}

function updateCardAfterCompression(item) {
  const card = dom.cardsGrid.querySelector(`.image-card[data-id="${item.id}"]`);
  if (!card) return;

  const loadingEl = card.querySelector('[data-role="loading"]');
  const imgEl = card.querySelector('[data-role="preview-img"]');
  const dimBadge = card.querySelector('[data-role="dim-badge"]');
  const sizeBadge = card.querySelector('[data-role="size-badge"]');
  const trimPill = card.querySelector('[data-role="trim-pill"]');
  const savingsText = card.querySelector('[data-role="savings-text"]');
  const singleDownloadBtn = card.querySelector('[data-action="download-single"]');

  if (loadingEl && item.bgState !== 'removing') {
    loadingEl.classList.add('hidden');
  }
  if (imgEl && item.previewUrl) {
    imgEl.src = item.previewUrl;
    imgEl.classList.remove('hidden');
  }

  if (dimBadge) {
    const qPercent = Math.round(item.qualityUsed * 100);
    dimBadge.textContent = `${item.outputDim}×${item.outputDim} • q${qPercent}`;
  }

  if (sizeBadge) {
    const kbText = formatKilobytes(item.webpSize);
    sizeBadge.className = 'size-badge under-limit';
    sizeBadge.innerHTML = `${ICONS.check}<span>${kbText} • &lt;200 KB</span>`;
  }

  if (trimPill) {
    const { trimBounds } = getActiveSourceAndBounds(item);
    const showTrimInfo = state.autoTrim && trimBounds?.trimmed;
    trimPill.textContent = showTrimInfo
      ? `Trimmed • ${state.paddingPct}% pad`
      : `${state.paddingPct}% pad`;
    trimPill.classList.remove('hidden');
  }

  if (savingsText) {
    const origFormatted = formatOriginalSize(item.originalSize);
    if (item.originalSize > item.webpSize) {
      const pct = Math.round((1 - item.webpSize / item.originalSize) * 100);
      savingsText.textContent = `${origFormatted} → -${pct}%`;
    } else {
      savingsText.textContent = origFormatted;
    }
  }

  if (singleDownloadBtn) {
    singleDownloadBtn.disabled = item.compressing;
  }

  updateCardBgStatusUI(item);
}

function updateCardNamingBadge(item) {
  const card = dom.cardsGrid.querySelector(`.image-card[data-id="${item.id}"]`);
  if (!card) return;

  const tagEl = card.querySelector('[data-role="naming-tag"]');
  const regenBtn = card.querySelector('[data-action="regen-ai"]');

  if (regenBtn) {
    regenBtn.classList.toggle('hidden', !state.apiKey);
    regenBtn.disabled = item.namingSource === 'loading' || !item.aiThumbBase64;
  }

  if (!tagEl) return;

  if (item.namingSource === 'loading') {
    tagEl.className = 'naming-tag loading';
    tagEl.innerHTML = `<span class="spinner spinner-xs"></span><span>AI Naming...</span>`;
  } else if (item.namingSource === 'ai') {
    tagEl.className = 'naming-tag ai';
    tagEl.textContent = '✦ AI Category';
  } else if (item.namingSource === 'edited') {
    tagEl.className = 'naming-tag edited';
    tagEl.textContent = '✎ Custom';
  } else {
    tagEl.className = 'naming-tag fallback';
    tagEl.textContent = 'Fallback';
  }
}

function syncStudioControlIndicators() {
  // Auto BG Removal toggle indicator
  dom.autoBgRemoveLabel.classList.toggle('active', state.autoBgRemove);
  dom.autoBgRemoveStatePill.textContent = state.autoBgRemove ? 'ON' : 'OFF';

  if (dom.dropzoneBgIcon && dom.dropzoneBgHint) {
    dom.dropzoneBgIcon.classList.toggle('pill-cyan', state.autoBgRemove);
    dom.dropzoneBgHint.textContent = state.autoBgRemove
      ? 'Auto BG Removal ON (@imgly AI Cutout)'
      : 'BG Removal OFF (Preserves PNG Alpha)';
  }

  // Padding & Auto-Trim indicators
  dom.paddingValueBtn.textContent = `${state.paddingPct}%`;
  if (dom.graphicSafeFrame) {
    dom.graphicSafeFrame.style.inset = `${Math.max(3, state.paddingPct)}%`;
  }
  if (dom.dropzoneTrimHint) {
    const prefix = state.autoTrim ? 'Auto-Trim + ' : '';
    dom.dropzoneTrimHint.textContent = `${prefix}${state.paddingPct}% Uniform Safe Padding`;
  }
}

function setPreviewBackground(bgMode) {
  state.previewBg = bgMode;
  document.documentElement.dataset.previewBg = bgMode;
  for (const btn of dom.bgSwatchBtns) {
    const isActive = btn.dataset.bg === bgMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  }
}

function updateWorkspaceToolbar() {
  const count = state.items.length;

  if (count === 0) {
    dom.emptyDropzoneSection.classList.remove('hidden');
    dom.batchWorkspaceSection.classList.add('hidden');
    return;
  }

  dom.emptyDropzoneSection.classList.add('hidden');
  dom.batchWorkspaceSection.classList.remove('hidden');

  dom.batchCountText.textContent = count === 1 ? '1 Image' : `${count} Images`;

  const totalWebpBytes = state.items.reduce((acc, it) => acc + (it.webpSize || 0), 0);
  const totalOrigBytes = state.items.reduce((acc, it) => acc + (it.originalSize || 0), 0);

  if (totalOrigBytes > totalWebpBytes && totalWebpBytes > 0) {
    const savedPct = Math.round((1 - totalWebpBytes / totalOrigBytes) * 100);
    dom.batchSizeText.textContent = `${formatOriginalSize(totalWebpBytes)} total (-${savedPct}%)`;
  } else {
    dom.batchSizeText.textContent = `${formatOriginalSize(totalWebpBytes)} total`;
  }

  const anyBusy = state.items.some((it) => it.compressing || it.bgState === 'removing');
  if (anyBusy) {
    dom.batchComplianceBadge.className = 'compliance-pill processing';
    dom.batchComplianceBadge.innerHTML = `<span>Processing...</span>`;
  } else {
    dom.batchComplianceBadge.className = 'compliance-pill';
    dom.batchComplianceBadge.innerHTML = `${ICONS.check}<span>All &lt; 200 KB</span>`;
  }

  dom.rerunAiAllBtn.classList.toggle('hidden', !state.apiKey);
  dom.rerunAiAllBtn.disabled = anyBusy;

  // Smart Download Rules:
  // - ONLY 1 image -> Direct single .webp download (DO NOT zip)
  // - 2 OR MORE images -> Package & download all as a single .zip file
  dom.mainDownloadBtn.disabled = anyBusy;

  if (anyBusy) {
    dom.mainDownloadIcon.innerHTML = '';
    dom.mainDownloadLabel.textContent = 'Processing...';
  } else if (count === 1) {
    const singleSlug = state.items[0].slug || 'category-image';
    dom.mainDownloadIcon.innerHTML = ICONS.downloadSingle;
    dom.mainDownloadLabel.textContent = `Download .webp`;
    dom.mainDownloadBtn.title = `Download ${singleSlug}.webp directly (single file, not zipped)`;
  } else {
    dom.mainDownloadIcon.innerHTML = ICONS.downloadZip;
    dom.mainDownloadLabel.textContent = `Download All (${count}) as .zip`;
    dom.mainDownloadBtn.title = `Download all ${count} WebP images packaged as a single .zip archive`;
  }
}

/* ============================================================================
   Per-Item Processing, Background Removal & Revert Flows
   ============================================================================ */

/**
 * Renders the currently active image source (either BG-removed cutout or untouched original)
 * through Auto-Trim -> 1:1 Transparent Canvas + Uniform Safe Padding -> <200 KB WebP.
 */
async function renderItemActiveSourceToWebP(item) {
  const { sourceBlob, trimBounds, setTrimBounds } = getActiveSourceAndBounds(item);
  let decoded = null;
  try {
    decoded = await decodeImageSource(sourceBlob);
    let bounds = trimBounds;
    if (!bounds) {
      bounds = detectTrimBounds(decoded);
      setTrimBounds(bounds);
    }

    const activeBounds = state.autoTrim ? bounds : null;
    const compressionResult = await compressToSquareWebPUnder200KB(
      decoded,
      state.canvasSize,
      activeBounds,
      state.paddingPct
    );

    if (!state.items.some((it) => it.id === item.id)) return;

    if (item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
    item.webpBlob = compressionResult.blob;
    item.webpSize = compressionResult.blob.size;
    item.outputDim = compressionResult.outputDim;
    item.qualityUsed = compressionResult.qualityUsed;
    item.previewUrl = URL.createObjectURL(compressionResult.blob);
    item.compressing = false;

    updateCardAfterCompression(item);
    updateWorkspaceToolbar();
  } finally {
    if (decoded) decoded.dispose();
  }
}

/**
 * Applies client-side BG removal to a single item (using cached cutout if already computed),
 * then runs Auto-Trim and 1:1 <200 KB WebP placement.
 */
async function applyBgRemovalToItem(item) {
  if (!state.items.some((it) => it.id === item.id)) return;

  item.userRevertedBg = false;

  // Instant restore if cutout was previously computed for this item
  if (item.bgRemovedBlob) {
    item.bgState = 'removed';
    item.compressing = true;
    updateCardBgStatusUI(item);
    updateWorkspaceToolbar();
    await renderItemActiveSourceToWebP(item);
    return;
  }

  item.bgState = 'removing';
  item.bgProgressText = 'Removing BG...';
  item.compressing = true;

  const card = dom.cardsGrid.querySelector(`.image-card[data-id="${item.id}"]`);
  if (card) {
    const sizeBadge = card.querySelector('[data-role="size-badge"]');
    if (sizeBadge) {
      sizeBadge.className = 'size-badge compressing';
      sizeBadge.textContent = 'Cutout...';
    }
  }

  updateCardBgStatusUI(item);
  updateWorkspaceToolbar();

  try {
    const cutoutBlob = await bgRemovalQueue.enqueue(() =>
      removeBackgroundClientSide(item.file, (progressMsg) => {
        if (!state.items.some((it) => it.id === item.id)) return;
        item.bgProgressText = progressMsg;
        updateCardBgStatusUI(item);
      })
    );

    if (!state.items.some((it) => it.id === item.id)) return;

    item.bgRemovedBlob = cutoutBlob;
    item.bgRemovedTrimBounds = null; // Freshly compute trim bounds on the cutout
    item.bgState = 'removed';
    item.bgProgressText = '';

    await renderItemActiveSourceToWebP(item);
  } catch (err) {
    console.error('[BG Removal Error]', err);
    if (!state.items.some((it) => it.id === item.id)) return;

    // Gracefully keep original untouched image on failure
    item.bgState = 'kept';
    item.bgProgressText = '';
    showToast(
      `BG removal unavailable (${err.message || 'CDN unreachable'}) — kept original image.`,
      'warn'
    );
    await renderItemActiveSourceToWebP(item);
  }
}

/**
 * Reverts a single "BG Removed" image back to its original untouched file ("Kept Alpha").
 */
async function revertSingleItemToOriginal(item) {
  if (!state.items.some((it) => it.id === item.id)) return;

  item.bgState = 'kept';
  item.userRevertedBg = true;
  item.compressing = true;

  const card = dom.cardsGrid.querySelector(`.image-card[data-id="${item.id}"]`);
  if (card) {
    const sizeBadge = card.querySelector('[data-role="size-badge"]');
    if (sizeBadge) {
      sizeBadge.className = 'size-badge compressing';
      sizeBadge.textContent = 'Reverting...';
    }
  }

  updateCardBgStatusUI(item);
  updateWorkspaceToolbar();

  await renderItemActiveSourceToWebP(item);
  showToast(`Reverted "${item.slug}.webp" to original image (Kept Alpha).`, 'info');
}

/* ============================================================================
   Batch Ingestion, Re-processing (Canvas/Trim/Padding), Removal & Clear All
   ============================================================================ */

async function handleIncomingFiles(fileList) {
  const rawFiles = Array.from(fileList || []);
  if (rawFiles.length === 0) return;

  const validFiles = rawFiles.filter(
    (f) => ALLOWED_MIME_TYPES.has((f.type || '').toLowerCase()) || ALLOWED_EXT_REGEX.test(f.name)
  );

  const rejectedCount = rawFiles.length - validFiles.length;
  if (rejectedCount > 0) {
    showToast(
      `Skipped ${rejectedCount} unsupported file${rejectedCount > 1 ? 's' : ''}. Use PNG, JPG, WebP, or AVIF.`,
      'warn'
    );
  }

  if (validFiles.length === 0) return;

  const shouldRemoveBgOnDrop = state.autoBgRemove;
  const createdItems = [];

  for (const file of validFiles) {
    const id = String(state.nextId++);
    const fallbackSlug = cleanOriginalFilenameToSlug(file.name);

    const item = {
      id,
      file,
      originalName: file.name,
      originalSize: file.size,
      baseSlug: fallbackSlug,
      slug: fallbackSlug,
      namingSource: state.apiKey ? 'loading' : 'fallback',
      manualLocked: false,
      bgState: shouldRemoveBgOnDrop ? 'removing' : 'kept', // 'kept' | 'removing' | 'removed'
      bgProgressText: shouldRemoveBgOnDrop ? 'Queued BG...' : '',
      bgRemovedBlob: null,
      bgRemovedTrimBounds: null,
      userRevertedBg: false,
      originalTrimBounds: null,
      webpBlob: null,
      previewUrl: null,
      webpSize: 0,
      outputDim: state.canvasSize,
      qualityUsed: 0.90,
      compressing: true,
      aiThumbBase64: null,
    };

    state.items.push(item);
    createdItems.push(item);
  }

  recomputeUniqueSlugs();

  for (const item of createdItems) {
    const cardEl = createCardElement(item);
    dom.cardsGrid.appendChild(cardEl);
    updateCardNamingBadge(item);
  }

  updateWorkspaceToolbar();

  await Promise.all(
    createdItems.map(async (item) => {
      try {
        // Prepare AI naming thumbnail right away from original image so Gemini Vision runs in parallel
        let origDecoded = null;
        try {
          origDecoded = await decodeImageSource(item.file);
          item.originalTrimBounds = detectTrimBounds(origDecoded);
          item.aiThumbBase64 = await createAiThumbnailBase64(
            origDecoded,
            item.originalTrimBounds
          );
        } finally {
          if (origDecoded) origDecoded.dispose();
        }

        if (!state.items.some((it) => it.id === item.id)) return;

        updateCardNamingBadge(item);
        if (state.apiKey) {
          runAiNamingForItem(item);
        }

        if (shouldRemoveBgOnDrop) {
          // Run client-side BG Removal BEFORE Auto-Trim & 1:1 1000x1000 canvas placement
          await applyBgRemovalToItem(item);
        } else {
          await renderItemActiveSourceToWebP(item);
        }
      } catch (err) {
        console.error(err);
        showToast(`Failed to process "${item.originalName}".`, 'error');
        removeItem(item.id);
      }
    })
  );
}

/**
 * Re-renders all loaded items with current canvasSize, autoTrim, and paddingPct,
 * preserving each item's active BG state ("BG Removed" vs "Kept Alpha").
 */
async function reprocessAllItems() {
  if (state.items.length === 0) return;

  const myGen = ++state.reprocessGeneration;
  const targetSize = state.canvasSize;
  const useAutoTrim = state.autoTrim;
  const paddingPct = state.paddingPct;

  const eligibleItems = state.items.filter((it) => it.bgState !== 'removing');
  for (const item of eligibleItems) {
    item.compressing = true;
    const card = dom.cardsGrid.querySelector(`.image-card[data-id="${item.id}"]`);
    if (card) {
      const sizeBadge = card.querySelector('[data-role="size-badge"]');
      if (sizeBadge) {
        sizeBadge.className = 'size-badge compressing';
        sizeBadge.textContent = 'Updating...';
      }
    }
  }
  updateWorkspaceToolbar();

  await Promise.all(
    eligibleItems.map(async (item) => {
      const { sourceBlob, trimBounds, setTrimBounds } = getActiveSourceAndBounds(item);
      let decoded = null;
      try {
        decoded = await decodeImageSource(sourceBlob);
        if (myGen !== state.reprocessGeneration) return;

        let bounds = trimBounds;
        if (!bounds) {
          bounds = detectTrimBounds(decoded);
          setTrimBounds(bounds);
        }
        const activeBounds = useAutoTrim ? bounds : null;
        const res = await compressToSquareWebPUnder200KB(
          decoded,
          targetSize,
          activeBounds,
          paddingPct
        );

        if (myGen !== state.reprocessGeneration) return;
        if (!state.items.some((it) => it.id === item.id)) return;

        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        item.webpBlob = res.blob;
        item.webpSize = res.blob.size;
        item.outputDim = res.outputDim;
        item.qualityUsed = res.qualityUsed;
        item.previewUrl = URL.createObjectURL(res.blob);
        item.compressing = false;
        updateCardAfterCompression(item);
      } catch (err) {
        console.error(err);
        item.compressing = false;
      } finally {
        if (decoded) decoded.dispose();
      }
    })
  );

  if (myGen === state.reprocessGeneration) {
    updateWorkspaceToolbar();
  }
}

let paddingDebounceTimer = null;
function schedulePaddingReprocess() {
  if (paddingDebounceTimer) clearTimeout(paddingDebounceTimer);
  paddingDebounceTimer = setTimeout(() => {
    paddingDebounceTimer = null;
    reprocessAllItems();
  }, 160);
}

function removeItem(id) {
  const idx = state.items.findIndex((it) => it.id === id);
  if (idx === -1) return;

  const [removed] = state.items.splice(idx, 1);
  if (removed.previewUrl) {
    URL.revokeObjectURL(removed.previewUrl);
  }

  const cardEl = dom.cardsGrid.querySelector(`.image-card[data-id="${id}"]`);
  if (cardEl) cardEl.remove();

  recomputeUniqueSlugs();
  updateWorkspaceToolbar();
}

function clearAllItems() {
  state.reprocessGeneration++;
  for (const item of state.items) {
    if (item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
  state.items = [];
  dom.cardsGrid.innerHTML = '';
  dom.fileInput.value = '';
  updateWorkspaceToolbar();
}

/* ============================================================================
   Smart Download Execution (1 image -> .webp directly | 2+ images -> .zip)
   ============================================================================ */

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function handleMainSmartDownload() {
  if (state.items.length === 0) return;

  if (
    document.activeElement &&
    document.activeElement.classList.contains('filename-input')
  ) {
    document.activeElement.blur();
  }
  recomputeUniqueSlugs();

  const readyItems = state.items.filter((it) => it.webpBlob && !it.compressing);
  if (readyItems.length === 0) return;

  // RULE 1: ONLY 1 image in workspace -> Download single .webp directly (DO NOT zip)
  if (readyItems.length === 1) {
    const only = readyItems[0];
    triggerBlobDownload(only.webpBlob, `${only.slug}.webp`);
    showToast(`Downloaded ${only.slug}.webp (${formatKilobytes(only.webpSize)})`, 'success');
    return;
  }

  // RULE 2: 2 OR MORE images in workspace -> Package all processed images into a single .zip
  const prevLabel = dom.mainDownloadLabel.textContent;
  dom.mainDownloadBtn.disabled = true;
  dom.mainDownloadLabel.textContent = 'Packaging .zip...';

  try {
    const zipEntries = readyItems.map((it) => ({
      name: `${it.slug}.webp`,
      blob: it.webpBlob,
    }));

    const zipBlob = await createZipBlob(zipEntries);
    triggerBlobDownload(zipBlob, 'category-images-webp.zip');
    showToast(`Downloaded ${readyItems.length} WebP images as category-images-webp.zip`, 'success');
  } catch (err) {
    console.error(err);
    showToast('Failed to package ZIP archive.', 'error');
  } finally {
    dom.mainDownloadBtn.disabled = false;
    dom.mainDownloadLabel.textContent = prevLabel;
    updateWorkspaceToolbar();
  }
}

/* ============================================================================
   Gemini API Key Management (localStorage)
   ============================================================================ */

function loadSavedApiKey() {
  try {
    const saved = (localStorage.getItem(STORAGE_API_KEY) || '').trim();
    state.apiKey = saved;
    dom.geminiApiKeyInput.value = saved;
  } catch {
    state.apiKey = '';
  }
  syncApiKeyStatusUI();
}

function saveApiKey(rawKey) {
  const trimmed = (rawKey || '').trim();
  state.apiKey = trimmed;

  try {
    if (trimmed) {
      localStorage.setItem(STORAGE_API_KEY, trimmed);
    } else {
      localStorage.removeItem(STORAGE_API_KEY);
    }
  } catch (err) {
    console.warn('localStorage unavailable:', err);
  }

  syncApiKeyStatusUI();
  updateWorkspaceToolbar();

  for (const item of state.items) {
    updateCardNamingBadge(item);
  }
}

function syncApiKeyStatusUI() {
  const hasKey = Boolean(state.apiKey);

  if (hasKey) {
    dom.apiStatusBadge.classList.add('active');
    dom.apiStatusText.textContent = 'AI Ready (2.5 Flash)';
    dom.clearApiKeyBtn.classList.remove('hidden');
    dom.dropzoneAiHint.textContent = 'AI Category Naming Active (gemini-2.5-flash)';
  } else {
    dom.apiStatusBadge.classList.remove('active');
    dom.apiStatusText.textContent = 'No API Key (Fallback)';
    dom.clearApiKeyBtn.classList.add('hidden');
    dom.dropzoneAiHint.textContent = 'AI Naming (Add Gemini API Key above, or auto kebab-case)';
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ============================================================================
   PWA Registration & Desktop Install Prompt
   ============================================================================ */

function initPwaSupport() {
  const isHttp = location.protocol === 'http:' || location.protocol === 'https:';
  if (!isHttp) return;

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service worker registration skipped:', err);
      });
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (dom.installPwaBtn) {
      dom.installPwaBtn.classList.remove('hidden');
    }
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    if (dom.installPwaBtn) {
      dom.installPwaBtn.classList.add('hidden');
    }
    showToast('Category WebP Studio installed as a desktop app!', 'success');
  });

  if (dom.installPwaBtn) {
    dom.installPwaBtn.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice.catch(() => {});
      state.deferredInstallPrompt = null;
      dom.installPwaBtn.classList.add('hidden');
    });
  }
}

/* ============================================================================
   Event Listeners & Initialization
   ============================================================================ */

function initEvents() {
  // API Key Form Save
  dom.apiKeyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = dom.geminiApiKeyInput.value.trim();
    saveApiKey(val);

    if (val) {
      showToast('Gemini API Key saved in localStorage.', 'success');
      const fallbackItems = state.items.filter(
        (it) => it.namingSource === 'fallback' && !it.manualLocked && it.aiThumbBase64
      );
      if (fallbackItems.length > 0) {
        fallbackItems.forEach((it) => runAiNamingForItem(it));
      }
    } else {
      showToast('Removed Gemini API Key. Using kebab-case filename fallback.', 'info');
    }
  });

  // Show/Hide API Key
  dom.toggleKeyVisibilityBtn.addEventListener('click', () => {
    const isPassword = dom.geminiApiKeyInput.type === 'password';
    dom.geminiApiKeyInput.type = isPassword ? 'text' : 'password';
    dom.eyeIconOpen.classList.toggle('hidden', isPassword);
    dom.eyeIconClosed.classList.toggle('hidden', !isPassword);
  });

  // Clear API Key
  dom.clearApiKeyBtn.addEventListener('click', () => {
    dom.geminiApiKeyInput.value = '';
    saveApiKey('');
    showToast('Cleared saved Gemini API Key.', 'info');
  });

  // Canvas Dimension Selector
  dom.canvasSizeSelect.addEventListener('change', () => {
    state.canvasSize = Number(dom.canvasSizeSelect.value) || 1000;
    reprocessAllItems();
  });

  // Optional Client-Side Auto Background Removal Toggle (Default OFF)
  dom.autoBgRemoveCheckbox.addEventListener('change', () => {
    state.autoBgRemove = dom.autoBgRemoveCheckbox.checked;
    syncStudioControlIndicators();

    if (state.autoBgRemove) {
      const pendingItems = state.items.filter(
        (it) => it.bgState === 'kept' && !it.userRevertedBg
      );
      if (pendingItems.length > 0) {
        showToast(
          `Auto BG Removal ON — processing ${pendingItems.length} image${pendingItems.length > 1 ? 's' : ''}...`,
          'info'
        );
        pendingItems.forEach((it) => applyBgRemovalToItem(it));
      } else {
        showToast('Auto BG Removal ON for incoming images.', 'info');
      }
    } else {
      showToast('Auto BG Removal OFF (existing cutouts kept; click Revert on any card to restore).', 'info');
    }
  });

  // Smart Auto-Trim Toggle
  dom.autoTrimCheckbox.addEventListener('change', () => {
    state.autoTrim = dom.autoTrimCheckbox.checked;
    syncStudioControlIndicators();
    reprocessAllItems();
  });

  // Uniform Safe Padding Slider (0% - 25%, default 10%)
  dom.paddingRangeInput.addEventListener('input', () => {
    state.paddingPct = Math.min(25, Math.max(0, Number(dom.paddingRangeInput.value) || 0));
    syncStudioControlIndicators();
    schedulePaddingReprocess();
  });

  // Click readout pill to reset padding back to 10% default
  dom.paddingValueBtn.addEventListener('click', () => {
    if (state.paddingPct === DEFAULT_PADDING_PCT) return;
    state.paddingPct = DEFAULT_PADDING_PCT;
    dom.paddingRangeInput.value = String(DEFAULT_PADDING_PCT);
    syncStudioControlIndicators();
    reprocessAllItems();
    showToast('Reset safe padding to 10% default.', 'info');
  });

  // Background Preview Swatches (Visual check only — exported WebP stays transparent)
  for (const btn of dom.bgSwatchBtns) {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.bg || 'checkerboard';
      setPreviewBackground(mode);
    });
  }

  // Browse / File Picker Triggers
  const openFilePicker = () => dom.fileInput.click();

  dom.dropzone.addEventListener('click', openFilePicker);
  dom.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFilePicker();
    }
  });

  dom.addMoreBtn.addEventListener('click', openFilePicker);
  dom.appendDropStrip.addEventListener('click', openFilePicker);
  dom.appendDropStrip.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFilePicker();
    }
  });

  dom.fileInput.addEventListener('change', () => {
    if (dom.fileInput.files && dom.fileInput.files.length > 0) {
      handleIncomingFiles(dom.fileInput.files);
      dom.fileInput.value = '';
    }
  });

  // Batch Toolbar Actions
  dom.rerunAiAllBtn.addEventListener('click', () => {
    if (!state.apiKey) {
      showToast('Paste and save your Gemini API Key first.', 'warn');
      return;
    }
    state.items.forEach((it) => runAiNamingForItem(it, { forceOverwriteManual: true }));
  });

  dom.clearAllBtn.addEventListener('click', () => {
    clearAllItems();
    showToast('Workspace cleared. Ready for next batch.', 'info');
  });

  dom.mainDownloadBtn.addEventListener('click', handleMainSmartDownload);

  // Full-Window Drag & Drop Handling
  let dragDepth = 0;

  const hasFiles = (e) =>
    e.dataTransfer &&
    Array.from(e.dataTransfer.types || []).includes('Files');

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dom.dropzone.classList.add('drag-active');
    if (state.items.length > 0) {
      dom.windowDropOverlay.classList.add('visible');
    }
  });

  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      dom.dropzone.classList.remove('drag-active');
      dom.windowDropOverlay.classList.remove('visible');
    }
  });

  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dom.dropzone.classList.remove('drag-active');
    dom.windowDropOverlay.classList.remove('visible');

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleIncomingFiles(e.dataTransfer.files);
    }
  });

  // Clipboard Image Paste (Ctrl+V / Cmd+V)
  window.addEventListener('paste', (e) => {
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

    const files = Array.from(e.clipboardData?.files || []);
    if (files.length > 0) {
      handleIncomingFiles(files);
    }
  });
}

// Boot
loadSavedApiKey();
syncStudioControlIndicators();
initEvents();
initPwaSupport();
updateWorkspaceToolbar();
