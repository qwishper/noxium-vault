// Generates SLH-DSA-SHA2-128s vectors (context "noxium/v1") for the Solidity verifier tests.
//   node --experimental-strip-types test/gen-slh-vectors.ts ../contracts/test/vectors/slh.json
import { writeFileSync } from 'node:fs';
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js';
import { keccak256, sha256, toHex, toBytes } from 'viem';

const ctx = new TextEncoder().encode('noxium/v1');
const out = process.argv[2];
if (!out) throw new Error('usage: gen-slh-vectors.ts <out.json>');
const cases = [];
for (let i = 0; i < 6; i++) {
  const seed = toBytes(sha256(toBytes(`noxium slh vector seed ${i}`)));
  const kp = slh.keygen(new Uint8Array([...seed, ...seed.slice(0, 16)]));
  const digest = sha256(toBytes(`noxium slh vector digest ${i}`));
  const sig = slh.sign(toBytes(digest), kp.secretKey, { context: ctx });
  if (!slh.verify(sig, toBytes(digest), kp.publicKey, { context: ctx })) throw new Error('self-check failed');
  cases.push({ publicKey: toHex(kp.publicKey), keyCommitment: keccak256(kp.publicKey), digest, signature: toHex(sig) });
}
writeFileSync(out, JSON.stringify({ context: 'noxium/v1', count: cases.length, cases }, null, 2));
console.log(`wrote ${cases.length} vectors to ${out}`);
