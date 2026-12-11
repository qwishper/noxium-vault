// Generates cross-implementation test vectors for packages/zk-verifier/core.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { keccak256, toBytes } from 'viem';
import { commitments, deriveVaultKeys, SCHEME, signDigest } from '../dist/index.js';

const k = deriveVaultKeys('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art', '', SCHEME.ML_DSA_65);
const d1 = keccak256(toBytes('noxium vector 1'));
const d2 = keccak256(toBytes('noxium vector 2'));
const out = {
  context: 'noxium/v1',
  commitments: commitments(k),
  mldsa: signDigest(SCHEME.ML_DSA_65, k.master, d1),
  slhdsa: signDigest(SCHEME.SLH_DSA_128S, k.recovery, d2),
};
writeFileSync(resolve(process.argv[2]), JSON.stringify(out, null, 2));
console.log('vectors written');
