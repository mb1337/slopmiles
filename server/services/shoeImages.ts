import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_SHOE_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9_-]{1,80}\.(jpg|png|gif|webp|avif)$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const DATA_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i;

export function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function isValidBlobHash(hash: string): boolean {
  return SHA256_HEX_RE.test(hash);
}

export function getBlobsDir(): string {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
  return path.join(dataDir, 'blobs');
}

export function saveContentBlob(
  expectedHash: string,
  buffer: Buffer
): { hash: string; mime: DetectedImageType['mime']; ext: DetectedImageType['ext']; sizeBytes: number; filename: string } {
  const cleanHash = expectedHash.trim().toLowerCase();
  if (!isValidBlobHash(cleanHash)) {
    throw new Error('Invalid blob hash.');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Image data is empty.');
  }
  if (buffer.length > MAX_SHOE_IMAGE_BYTES) {
    throw new Error('Image is too large (max 5 MB).');
  }
  const actualHash = sha256Hex(buffer);
  if (actualHash !== cleanHash) {
    throw new Error('Blob hash mismatch.');
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    throw new Error('Unsupported image format. Please upload a JPEG, PNG, WebP, GIF, or AVIF image.');
  }
  const dir = getBlobsDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const filename = `${cleanHash}.${detected.ext}`;
  const targetPath = path.resolve(dir, filename);
  if (!targetPath.startsWith(path.resolve(dir) + path.sep)) {
    throw new Error('Invalid blob path.');
  }
  if (!fs.existsSync(targetPath)) {
    const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, targetPath);
  }
  return { hash: cleanHash, mime: detected.mime, ext: detected.ext, sizeBytes: buffer.length, filename };
}

export function resolveContentBlobPath(filename: string | null | undefined): string | null {
  if (!filename || !/^[a-f0-9]{64}\.(jpg|png|gif|webp|avif)$/.test(filename)) return null;
  const dir = path.resolve(getBlobsDir());
  const resolved = path.resolve(dir, filename);
  if (!resolved.startsWith(dir + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

export function hashShoeImageFile(filename: string | null | undefined): string | null {
  const target = resolveShoeImagePath(filename);
  if (!target) return null;
  try {
    return sha256Hex(fs.readFileSync(target));
  } catch {
    return null;
  }
}

export interface DetectedImageType {
  mime: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'image/avif';
  ext: 'jpg' | 'png' | 'gif' | 'webp' | 'avif';
}

export function getShoeImagesDir(): string {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
  return path.join(dataDir, 'shoe-images');
}

export function detectImageType(buffer: Buffer): DetectedImageType | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  // GIF: GIF87a / GIF89a
  const gifHeader = buffer.subarray(0, 6).toString('ascii');
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }

  // AVIF: ....ftypavif / ftypavis / ftypmif1 containing avif
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') {
      return { mime: 'image/avif', ext: 'avif' };
    }
    if (brand === 'mif1' && buffer.subarray(12, Math.min(buffer.length, 64)).includes('avif')) {
      return { mime: 'image/avif', ext: 'avif' };
    }
  }

  return null;
}

export function parseShoeImageDataUrl(dataUrl: string): Buffer {
  if (typeof dataUrl !== 'string') {
    throw new Error('Image data is required.');
  }
  const trimmed = dataUrl.trim();
  const match = DATA_URL_RE.exec(trimmed);
  if (!match) {
    throw new Error('Unsupported image format. Please upload a JPEG, PNG, WebP, GIF, or AVIF image.');
  }
  const base64 = match[1].replace(/\s+/g, '');
  // Rough pre-check before decoding huge payloads
  if (base64.length > Math.ceil((MAX_SHOE_IMAGE_BYTES * 4) / 3) + 64) {
    throw new Error('Image is too large (max 5 MB).');
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_SHOE_IMAGE_BYTES) {
    throw new Error('Image is empty or exceeds the 5 MB limit.');
  }
  if (!detectImageType(buffer)) {
    throw new Error('Unsupported image format. Please upload a JPEG, PNG, WebP, GIF, or AVIF image.');
  }
  return buffer;
}

export function saveShoeImageBuffer(
  shoeId: string,
  buffer: Buffer,
  previousFilename?: string | null
): { filename: string; mime: DetectedImageType['mime']; updatedAt: string; hash: string } {
  if (!SAFE_ID_RE.test(shoeId)) {
    throw new Error('Invalid shoe ID.');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Image data is empty.');
  }
  if (buffer.length > MAX_SHOE_IMAGE_BYTES) {
    throw new Error('Image is too large (max 5 MB).');
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    throw new Error('Unsupported image format. Please upload a JPEG, PNG, WebP, GIF, or AVIF image.');
  }

  const dir = getShoeImagesDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const filename = `${shoeId}.${detected.ext}`;
  const targetPath = path.resolve(dir, filename);
  if (!targetPath.startsWith(path.resolve(dir) + path.sep)) {
    throw new Error('Invalid image path.');
  }

  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, targetPath);

  if (previousFilename && previousFilename !== filename) {
    deleteShoeImageFile(previousFilename);
  }

  const hash = sha256Hex(buffer);
  // Mirror into content-addressed blobs dir so /api/blobs/:hash serves it immediately.
  try {
    saveContentBlob(hash, buffer);
  } catch {
    // non-fatal mirror failure
  }

  return {
    filename,
    mime: detected.mime,
    updatedAt: new Date().toISOString(),
    hash,
  };
}

export function resolveShoeImagePath(filename: string | null | undefined): string | null {
  if (!filename || !SAFE_FILENAME_RE.test(filename)) return null;
  const dir = path.resolve(getShoeImagesDir());
  const resolved = path.resolve(dir, filename);
  if (!resolved.startsWith(dir + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

export function deleteShoeImageFile(filename: string | null | undefined): void {
  const target = resolveShoeImagePath(filename);
  if (!target) return;
  try {
    fs.unlinkSync(target);
  } catch {
    // ignore missing/unremovable file
  }
}

export function deleteAllShoeImageFiles(): void {
  const dir = getShoeImagesDir();
  if (fs.existsSync(dir)) {
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (SAFE_FILENAME_RE.test(entry)) {
          try {
            fs.unlinkSync(path.join(dir, entry));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }
  const blobsDir = getBlobsDir();
  if (fs.existsSync(blobsDir)) {
    try {
      for (const entry of fs.readdirSync(blobsDir)) {
        if (/^[a-f0-9]{64}\.(jpg|png|gif|webp|avif)$/.test(entry)) {
          try {
            fs.unlinkSync(path.join(blobsDir, entry));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }
}
