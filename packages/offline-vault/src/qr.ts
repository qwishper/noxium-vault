import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/**
 * Splits a payload into numbered frames for an animated QR code, so signed
 * orders can leave the air-gapped machine without any cable or radio.
 * Frame format: NOXIUM:<index>/<total>:<checksum8>:<base64url chunk>
 */
export function encodeFrames(payload: string, chunkSize = 600): string[] {
  const b64 = Buffer.from(payload, 'utf8').toString('base64url');
  const sum = bytesToHex(sha256(new TextEncoder().encode(payload))).slice(0, 8);
  const total = Math.max(1, Math.ceil(b64.length / chunkSize));
  return Array.from({ length: total }, (_, i) => `NOXIUM:${i + 1}/${total}:${sum}:${b64.slice(i * chunkSize, (i + 1) * chunkSize)}`);
}

/** Reassembles frames in any order (duplicates allowed) and checks the checksum. */
export function decodeFrames(frames: string[]): string {
  const parts = new Map<number, string>();
  let total = 0;
  let sum = '';
  for (const f of frames) {
    const m = /^NOXIUM:(\d+)\/(\d+):([0-9a-f]{8}):([A-Za-z0-9_-]*)$/.exec(f.trim());
    if (!m) throw new Error(`malformed frame: ${f.slice(0, 32)}…`);
    const [, i, t, s, chunk] = m;
    if (sum && s !== sum) throw new Error('frames belong to different payloads');
    sum = s;
    total = Number(t);
    parts.set(Number(i), chunk);
  }
  if (parts.size !== total) throw new Error(`missing frames: have ${parts.size} of ${total}`);
  const b64 = Array.from({ length: total }, (_, i) => parts.get(i + 1)!).join('');
  const payload = Buffer.from(b64, 'base64url').toString('utf8');
  if (bytesToHex(sha256(new TextEncoder().encode(payload))).slice(0, 8) !== sum) throw new Error('checksum mismatch');
  return payload;
}
