import { describe, expect, it } from 'vitest';
import { maxUint256, encodeFunctionData, toHex } from 'viem';
import {
  commitments,
  decodeCalldata,
  decodeFrames,
  deriveVaultKeys,
  encodeFrames,
  erc20Abi,
  isValidMnemonic,
  kem,
  newMnemonic,
  noxiumVaultAbi,
  SCHEME,
  signDigest,
  verifySignedDigest,
} from '../src/index.js';

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const COLD = '0x00000000000000000000000000000000000c01d0' as const;
const DIGEST = ('0x' + 'ab'.repeat(32)) as `0x${string}`;

describe('keys', () => {
  it('generates valid 24-word mnemonics', () => {
    const m = newMnemonic();
    expect(m.split(' ')).toHaveLength(24);
    expect(isValidMnemonic(m)).toBe(true);
  });

  it('derives deterministic keys', () => {
    const a = commitments(deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65));
    const b = commitments(deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65));
    expect(a).toEqual(b);
    expect(new Set([a.masterKey, a.recoveryKey, a.duressKey]).size).toBe(3);
  });

  it('25th word opens an unrelated decoy vault', () => {
    const real = commitments(deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65));
    const decoy = commitments(deriveVaultKeys(MNEMONIC, 'blue-umbrella', SCHEME.ML_DSA_65));
    expect(decoy.masterKey).not.toBe(real.masterKey);
    expect(decoy.recoveryKey).not.toBe(real.recoveryKey);
  });

  it('rejects an invalid mnemonic', () => {
    expect(() => deriveVaultKeys('abandon '.repeat(24))).toThrow();
  });
});

describe('signing', () => {
  const k = deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65);

  it('ML-DSA-65 signs and verifies a digest', () => {
    const s = signDigest(SCHEME.ML_DSA_65, k.master, DIGEST);
    expect((s.signature.length - 2) / 2).toBe(3309);
    expect(verifySignedDigest(s, commitments(k).masterKey)).toBe(true);
  });

  it('SLH-DSA-128s signs and verifies a digest', () => {
    const s = signDigest(SCHEME.SLH_DSA_128S, k.recovery, DIGEST);
    expect((s.signature.length - 2) / 2).toBe(7856);
    expect(verifySignedDigest(s, commitments(k).recoveryKey)).toBe(true);
  }, 60_000);

  it('rejects tampered digest, wrong key commitment, swapped public key', () => {
    const s = signDigest(SCHEME.ML_DSA_65, k.master, DIGEST);
    expect(verifySignedDigest({ ...s, digest: ('0x' + 'cd'.repeat(32)) as `0x${string}` })).toBe(false);
    expect(verifySignedDigest(s, commitments(k).duressKey)).toBe(false);
    expect(verifySignedDigest({ ...s, publicKey: toHex(k.duress.publicKey) })).toBe(false);
  });
});

describe('anti-phishing decoder', () => {
  it('flags withdraw to a non-cold address as high risk', () => {
    const data = encodeFunctionData({
      abi: noxiumVaultAbi,
      functionName: 'withdraw',
      args: ['0x0000000000000000000000000000000000000001', '0x00000000000000000000000000000000000bad00', 5_000_000n, '0x'],
    });
    const r = decodeCalldata(data, { coldAddress: COLD });
    expect(r.functionName).toBe('withdraw');
    expect(r.risk).toBe('high');
  });

  it('withdraw to cold address is low risk', () => {
    const data = encodeFunctionData({
      abi: noxiumVaultAbi,
      functionName: 'withdraw',
      args: ['0x0000000000000000000000000000000000000001', COLD, 5_000_000n, '0x'],
    });
    expect(decodeCalldata(data, { coldAddress: COLD }).risk).toBe('low');
  });

  it('flags unlimited ERC-20 approvals', () => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [COLD, maxUint256] });
    const r = decodeCalldata(data);
    expect(r.risk).toBe('high');
    expect(r.warnings[0]).toMatch(/UNLIMITED/);
  });

  it('flags unknown selectors', () => {
    expect(decodeCalldata('0xdeadbeef00').risk).toBe('high');
  });
});

describe('QR frames', () => {
  it('round-trips a large payload in shuffled order', () => {
    const payload = JSON.stringify({ sig: 'x'.repeat(9000) });
    const frames = encodeFrames(payload, 400);
    expect(frames.length).toBeGreaterThan(10);
    expect(decodeFrames([...frames].reverse())).toBe(payload);
  });

  it('detects missing and tampered frames', () => {
    const frames = encodeFrames('hello quantum world', 4);
    expect(() => decodeFrames(frames.slice(1))).toThrow(/missing/);
    const bad = [...frames];
    bad[0] = bad[0].replace(/:([A-Za-z0-9_-]+)$/, ':AAAA');
    expect(() => decodeFrames(bad)).toThrow();
  });
});

describe('ML-KEM-768 memory sealing', () => {
  it('seals and opens', () => {
    const k = deriveVaultKeys(MNEMONIC).memory;
    const blob = kem.seal('strategy: rotate into T-bills at 03:00', k.publicKey, 'note-1');
    expect(kem.open(blob, k.secretKey).toString()).toBe('strategy: rotate into T-bills at 03:00');
  });

  it('fails with the wrong key or tampered data', () => {
    const k = deriveVaultKeys(MNEMONIC).memory;
    const other = kem.generateMemoryKeys();
    const blob = kem.seal('secret', k.publicKey);
    expect(() => kem.open(blob, other.secretKey)).toThrow();
    expect(() => kem.open({ ...blob, data: Buffer.from('tampered').toString('base64') }, k.secretKey)).toThrow();
  });
});

describe('ABI stays in sync with the compiled NoxiumVault', () => {
  it('every TS function, event and error exists in the forge artifact with the same signature', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { toFunctionSignature, toEventSignature } = await import('viem');
    const { noxiumVaultAbi } = await import('../src/abi.js');
    const art = JSON.parse(readFileSync(resolve(__dirname, '../../contracts/out/NoxiumVault.sol/NoxiumVault.json'), 'utf8')).abi as { type: string }[];
    const sig = (x: { type: string }) =>
      x.type === 'event' ? 'event ' + toEventSignature(x as never) : x.type === 'function' || x.type === 'error' ? x.type + ' ' + toFunctionSignature(x as never) : '';
    const outputs = (x: { type: string; outputs?: { type: string }[] }) => (x.outputs ?? []).map((o) => o.type).join(',');
    const have = new Map(art.map((x) => [sig(x), x as { type: string; outputs?: { type: string }[] }]));
    for (const item of noxiumVaultAbi as readonly { type: string; outputs?: { type: string }[] }[]) {
      const k = sig(item);
      expect(have.has(k), k).toBe(true);
      if (item.type === 'function') expect(outputs(item), k).toBe(outputs(have.get(k)!));
    }
  });
});
