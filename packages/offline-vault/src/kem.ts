import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Sealed blob: ML-KEM-768 encapsulation + AES-256-GCM (KEM-DEM hybrid). */
export interface SealedBlob {
  v: 1;
  alg: 'ML-KEM-768+AES-256-GCM';
  kem: string; // base64 ciphertext of the encapsulated key
  iv: string;
  tag: string;
  data: string;
  aad?: string;
}

const INFO = new TextEncoder().encode('noxium/memory/v1');

function aesKey(shared: Uint8Array): Buffer {
  return Buffer.from(hkdf(sha256, shared, undefined, INFO, 32));
}

export function generateMemoryKeys(seed?: Uint8Array) {
  return ml_kem768.keygen(seed);
}

export function seal(plaintext: Uint8Array | string, publicKey: Uint8Array, aad?: string): SealedBlob {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', aesKey(sharedSecret), iv);
  if (aad) c.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([c.update(typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext), c.final()]);
  return {
    v: 1,
    alg: 'ML-KEM-768+AES-256-GCM',
    kem: Buffer.from(cipherText).toString('base64'),
    iv: iv.toString('base64'),
    tag: c.getAuthTag().toString('base64'),
    data: data.toString('base64'),
    ...(aad ? { aad } : {}),
  };
}

export function open(blob: SealedBlob, secretKey: Uint8Array): Buffer {
  if (blob.v !== 1 || blob.alg !== 'ML-KEM-768+AES-256-GCM') throw new Error('unsupported blob');
  const shared = ml_kem768.decapsulate(Buffer.from(blob.kem, 'base64'), secretKey);
  const d = createDecipheriv('aes-256-gcm', aesKey(shared), Buffer.from(blob.iv, 'base64'));
  if (blob.aad) d.setAAD(Buffer.from(blob.aad, 'utf8'));
  d.setAuthTag(Buffer.from(blob.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(blob.data, 'base64')), d.final()]);
}
