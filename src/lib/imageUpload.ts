const MAX_INPUT_FILE_BYTES = 20 * 1024 * 1024; // 20 MB before client resize
const MAX_OUTPUT_DIMENSION = 640;
const OUTPUT_QUALITY = 0.84;

function loadFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read the selected image.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That file could not be decoded as an image.'));
    img.src = src;
  });
}

/**
 * Resizes and compresses a user-selected shoe image in the browser to a compact
 * WebP (or JPEG fallback) data URL ready for fast upload and crisp thumbnail display.
 */
export async function prepareShoeImageUpload(file: File): Promise<string> {
  if (!file || !(file instanceof File)) {
    throw new Error('Select an image file.');
  }
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (JPEG, PNG, WebP, or HEIC).');
  }
  if (file.type === 'image/svg+xml') {
    throw new Error('SVG files are not supported. Please choose a photo (JPEG, PNG, or WebP).');
  }
  if (file.size === 0) {
    throw new Error('Selected image file is empty.');
  }
  if (file.size > MAX_INPUT_FILE_BYTES) {
    throw new Error('Image file is too large (max 20 MB).');
  }

  const rawDataUrl = await loadFileAsDataUrl(file);
  const img = await loadImageElement(rawDataUrl);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  if (!srcWidth || !srcHeight) {
    throw new Error('Could not determine image dimensions.');
  }

  const scale = Math.min(1, MAX_OUTPUT_DIMENSION / Math.max(srcWidth, srcHeight));
  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing is unavailable in this browser.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  // Prefer WebP for compact size; fall back to JPEG if browser encodes PNG instead of WebP
  const webp = canvas.toDataURL('image/webp', OUTPUT_QUALITY);
  if (webp.startsWith('data:image/webp;base64,')) {
    return webp;
  }
  return canvas.toDataURL('image/jpeg', OUTPUT_QUALITY);
}
