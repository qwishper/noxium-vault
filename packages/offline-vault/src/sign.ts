import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { concat, hexToBytes, toHex, type Hex } from 'viem';
import { commitment, SCHEME, type KeyPair, type Scheme, type VaultKeys } from './keys.js';
import { ACTION_ROLE, type ActionName } from './digest.js';

export { SCHEME, type Scheme };

/** Domain-separation context passed to ML-DSA / SLH-DSA (FIPS 204/205 `ctx`). */
export const PQ_CONTEXT = new TextEncoder().encode('noxium/v1');


/**
 * Everything a relayer / zk prover needs to prove that `digest` was signed
 * under the key committed on-chain as `keyCommitment`.
 */
export interface SignedDigest {
  v: 1;
  scheme: Scheme;
  keyCommitment: Hex;
  digest: Hex;
  publicKey: Hex;
  signature: Hex;
}

function signer(scheme: Scheme) {
  return scheme === SCHEME.ML_DSA_65 ? ml_dsa65 : slh_dsa_sha2_128s;
}

export function signDigest(scheme: Scheme, key: KeyPair, digest: Hex): SignedDigest {
  const sig = signer(scheme).sign(hexToBytes(digest), key.secretKey, { context: PQ_CONTEXT });
  return {
    v: 1,
    scheme,
    keyCommitment: commitment(key.publicKey),
    digest,
    publicKey: toHex(key.publicKey),
    signature: toHex(sig),
  };
}

/** Full off-chain check: commitment matches the public key AND the signature verifies. */
export function verifySignedDigest(s: SignedDigest, expectedCommitment?: Hex): boolean {
  const pk = hexToBytes(s.publicKey);
  if (commitment(pk) !== s.keyCommitment) return false;
  if (expectedCommitment && expectedCommitment.toLowerCase() !== s.keyCommitment.toLowerCase()) return false;
  try {
    return signer(s.scheme).verify(hexToBytes(s.signature), hexToBytes(s.digest), pk, { context: PQ_CONTEXT });
  } catch {
    return false;
  }
}

/** Signs a vault action with the key the vault expects for it (master or recovery). */
export function signAction(keys: VaultKeys, action: ActionName, digest: Hex): SignedDigest {
  return ACTION_ROLE[action] === 'recovery' ? signDigest(SCHEME.SLH_DSA_128S, keys.recovery, digest) : signDigest(keys.masterScheme, keys.master, digest);
}

/** Signs the duress canary with the duress key. */
export function signDuress(keys: VaultKeys, digest: Hex): SignedDigest {
  return signDigest(keys.masterScheme, keys.duress, digest);
}

/**
 * The `proof` argument for a vault call checked by an on-chain verifier (SlhDsaPQVerifier):
 * publicKey || signature. Mock-verified vaults take '0x' after a relayer attestation instead.
 */
export function onchainProof(s: SignedDigest): Hex {
  return concat([s.publicKey, s.signature]);
}
