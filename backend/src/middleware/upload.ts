import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config/env.js';

fs.mkdirSync(config.uploadDir, { recursive: true });

export const uploadMedia = multer({
  dest: config.uploadDir,
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB max
    files: 1,
    fields: 10,
    fieldSize: 8 * 1024,
    parts: 11,
  },
});

export function detectImageMimeFromMagic(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  // WEBP: RIFF....WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export function detectAudioMimeFromMagic(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  // WebM / Matroska: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'audio/webm';
  // OGG: OggS
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  // WAV: RIFF....WAVE
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') {
    return 'audio/wav';
  }
  // MP3: ID3 or FF FB / FF F3 / FF F2
  if (
    buf.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  ) {
    return 'audio/mp3';
  }
  // MP4 / M4A: ....ftyp
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'audio/mp4';
  // FLAC: fLaC
  if (buf.subarray(0, 4).toString('ascii') === 'fLaC') return 'audio/flac';

  return null;
}

export function computeSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function safeDeleteTempFile(filePath?: string): void {
  if (!filePath) return;
  try {
    const resolved = path.resolve(filePath);
    if (path.dirname(resolved) === path.resolve(config.uploadDir) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch {
    // ignore cleanup errors
  }
}
