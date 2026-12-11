import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { keccak256, toHex, type Hex } from 'viem';

export const DERIVATION_SALT = 'noxium/v1';
export const LABELS = {
  master: 'ml-dsa-65/master',
  recovery: 'slh-dsa-128s/recovery',
  duress: 'ml-dsa-65/duress',
  masterSlh: 'slh-dsa-128s/master',
  duressSlh: 'slh-dsa-128s/duress',
  memory: 'ml-kem-768/memory',
} as const;

/** PQ signature schemes, numbered as in IPQVerifier / NoxiumVault. */
export const SCHEME = { ML_DSA_65: 0, SLH_DSA_128S: 1 } as const;
export type Scheme = (typeof SCHEME)[keyof typeof SCHEME];

/**
 * Scheme of the master + duress keys. SLH-DSA (hash-based) is the default because it is verified
 * fully on-chain by SlhDsaPQVerifier; ML-DSA needs an off-chain prover or the testnet mock.
 */
export const DEFAULT_MASTER_SCHEME: Scheme = SCHEME.SLH_DSA_128S;

export interface KeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface VaultKeys {
  /** scheme of master + duress (0 = ML-DSA-65, 1 = SLH-DSA-128s) */
  masterScheme: Scheme;
  /** day-to-day admin actions */
  master: KeyPair;
  /** SLH-DSA-SHA2-128s: key rotation and unlock */
  recovery: KeyPair;
  /** signs the duress canary (same scheme as master) */
  duress: KeyPair;
  /** ML-KEM-768: agent memory sealing */
  memory: KeyPair;
}

export interface KeyCommitments {
  masterKey: Hex;
  recoveryKey: Hex;
  duressKey: Hex;
}

/** 24-word BIP-39 mnemonic (256 bits of entropy). */
export function newMnemonic(): string {
  return generateMnemonic(wordlist, 256);
}

export function isValidMnemonic(m: string): boolean {
  return validateMnemonic(normalize(m), wordlist);
}

function normalize(m: string): string {
  return m.trim().toLowerCase().split(/\s+/).join(' ');
}

function sub(seed: Uint8Array, label: string, len: number): Uint8Array {
  return hkdf(sha512, seed, new TextEncoder().encode(DERIVATION_SALT), new TextEncoder().encode(label), len);
}

/**
 * Deterministically derive every vault key from a mnemonic.
 * An empty passphrase opens the real vault; any other passphrase (the "25th word")
 * opens an unrelated decoy vault, indistinguishable from a real one.
 */
export function deriveVaultKeys(mnemonic: string, passphrase = '', masterScheme: Scheme = DEFAULT_MASTER_SCHEME): VaultKeys {
  const m = normalize(mnemonic);
  if (!validateMnemonic(m, wordlist)) throw new Error('invalid BIP-39 mnemonic');
  const seed = mnemonicToSeedSync(m, passphrase);
  const slh = (label: string) => slh_dsa_sha2_128s.keygen(sub(seed, label, slh_dsa_sha2_128s.lengths.seed!));
  const ml = (label: string) => ml_dsa65.keygen(sub(seed, label, ml_dsa65.lengths.seed!));
  const isSlh = masterScheme === SCHEME.SLH_DSA_128S;
  return {
    masterScheme,
    master: isSlh ? slh(LABELS.masterSlh) : ml(LABELS.master),
    recovery: slh(LABELS.recovery),
    duress: isSlh ? slh(LABELS.duressSlh) : ml(LABELS.duress),
    memory: ml_kem768.keygen(sub(seed, LABELS.memory, ml_kem768.lengths.seed!)),
  };
}

/** On-chain key commitment: keccak256 of the raw public key. */
export function commitment(publicKey: Uint8Array): Hex {
  return keccak256(toHex(publicKey));
}

export function commitments(keys: VaultKeys): KeyCommitments {
  return {
    masterKey: commitment(keys.master.publicKey),
    recoveryKey: commitment(keys.recovery.publicKey),
    duressKey: commitment(keys.duress.publicKey),
  };
}
