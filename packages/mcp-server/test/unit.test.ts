import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex } from 'viem';
import { kem } from '@noxium/vault';
import { buildCost, runQaoa, sliceOrder, entropy } from '../src/tools/qaoa.js';
import { classify, scanBitcoin } from '../src/tools/exposure.js';
import { chooseRequirement, parseChallenge, usdg } from '../src/tools/x402.js';
import { assess } from '../src/tools/guardian.js';
import { MemoryStore } from '../src/tools/memory.js';

const ASSETS = [
  { symbol: 'TSLA', expectedReturn: 0.14, volatility: 0.55 },
  { symbol: 'AMZN', expectedReturn: 0.11, volatility: 0.3 },
  { symbol: 'TBILL', expectedReturn: 0.045, volatility: 0.01 },
  { symbol: 'PLTR', expectedReturn: 0.18, volatility: 0.7 },
  { symbol: 'GOLD', expectedReturn: 0.06, volatility: 0.15 },
];

describe('QAOA', () => {
  it('state stays normalised and finds a feasible selection near the optimum', () => {
    const r = runQaoa({ assets: ASSETS, budget: 2, layers: 2 });
    expect(r.selection).toHaveLength(2);
    expect(r.approximationRatio).toBeGreaterThan(0.9);
    const total = Object.values(r.weights).reduce((s, v) => s + v, 0);
    expect(total).toBeCloseTo(1, 3);
  });

  it('cost function penalises wrong budget', () => {
    const c = buildCost({ assets: ASSETS, budget: 2 });
    const twoAssets = 0b00011;
    const allAssets = 0b11111;
    expect(c[allAssets]).toBeGreaterThan(c[twoAssets]);
  });

  it('rejects oversized problems', () => {
    expect(() => runQaoa({ assets: Array.from({ length: 15 }, (_, i) => ({ symbol: `A${i}`, expectedReturn: 0.1, volatility: 0.2 })), budget: 3 })).toThrow();
  });

  it('randomised slicing preserves the total', async () => {
    const e = await entropy(16, undefined);
    const s = sliceOrder(1000, 8, 240, e.values);
    expect(s).toHaveLength(8);
    expect(s.reduce((a, b) => a + b.amount, 0)).toBeCloseTo(1000, 5);
    expect(s.every((x) => x.atMinute >= 0 && x.atMinute <= 240)).toBe(true);
  });

  it('uses QRNG data when the endpoint answers', async () => {
    const fake = (async () => new Response(JSON.stringify({ success: true, data: [1, 2, 3, 4] }))) as typeof fetch;
    const e = await entropy(4, 'https://qrng.example', fake);
    expect(e.source).toMatch(/QRNG/);
  });
});

describe('exposure', () => {
  it('classifies address formats', () => {
    expect(classify('0x71C7656EC7ab88b098defB751B7401B5f6d8976F')).toBe('evm');
    expect(classify('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toBe('btc-p2pkh');
    expect(classify('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toBe('btc-p2wpkh');
    expect(classify('bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297')).toBe('btc-p2tr');
    expect(classify('hello')).toBe('unknown');
  });

  it('taproot is always exposed', async () => {
    const r = await scanBitcoin('bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297');
    expect(r.exposed).toBe(true);
  });

  it('spent P2PKH is exposed, unspent is hidden', async () => {
    const mk = (spent: number) => (async () => new Response(JSON.stringify({ chain_stats: { funded_txo_count: 3, spent_txo_count: spent } }))) as typeof fetch;
    expect((await scanBitcoin('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', mk(2))).exposed).toBe(true);
    expect((await scanBitcoin('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', mk(0))).exposed).toBe(false);
  });
});

describe('x402', () => {
  const USDG = '0x0000000000000000000000000000000000000Ab1'.toLowerCase() as `0x${string}`;
  const ch = parseChallenge({
    x402Version: 1,
    accepts: [
      { scheme: 'exact', network: 'base', maxAmountRequired: '100', payTo: '0x0000000000000000000000000000000000000001', asset: '0x0000000000000000000000000000000000000002' },
      { scheme: 'noxium-vault', network: 'eip155:46630', maxAmountRequired: '2400000', payTo: '0x0000000000000000000000000000000000000003', asset: USDG },
    ],
  });

  it('picks the USDG option within limits', () => {
    const r = chooseRequirement(ch, { usdg: USDG, chainId: 46630, maxAmount: usdg(5), remaining: usdg(10) });
    expect('amount' in r && r.amount).toBe(2_400_000n);
  });

  it('refuses above the caller limit or on-chain allowance', () => {
    expect(chooseRequirement(ch, { usdg: USDG, chainId: 46630, maxAmount: usdg(1), remaining: usdg(10) })).toHaveProperty('error');
    expect(chooseRequirement(ch, { usdg: USDG, chainId: 46630, maxAmount: usdg(5), remaining: usdg(2) })).toHaveProperty('error');
  });

  it('rejects non-x402 bodies', () => {
    expect(() => parseChallenge({ hello: 1 })).toThrow();
  });
});

describe('guardian rules', () => {
  it('evacuates on a crossed threshold, watches at half', () => {
    expect(assess({ oracleDeviationPct: 41 }).evacuate).toBe(true);
    expect(assess({ protocolPaused: true }).severity).toBe('critical');
    expect(assess({ oracleDeviationPct: 15 }).severity).toBe('watch');
    expect(assess({}).severity).toBe('none');
  });
});

describe('memory', () => {
  it('agent mode round-trips; vault mode is write-only for the agent', () => {
    const home = mkdtempSync(join(tmpdir(), 'noxium-'));
    const vaultKeys = kem.generateMemoryKeys();
    const m = new MemoryStore(home, toHex(vaultKeys.publicKey));
    m.write('plan', 'buy T-bills at 3am');
    expect(m.read('plan')).toBe('buy T-bills at 3am');
    m.write('audit', 'agent saw prompt injection at 03:00', 'vault');
    expect(() => m.read('audit')).toThrow(/vault owner/);
    expect(m.list().map((x) => x.name).sort()).toEqual(['audit', 'plan']);
    expect(() => m.write('../escape', 'x')).toThrow();
  });
});

describe('QRNG with an API key', () => {
  it('sends x-api-key and maps uint16 samples to [0,1)', async () => {
    let seen: Headers | undefined;
    const f = (async (_url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return new Response(JSON.stringify({ success: true, type: 'uint16', length: 2, data: [0, 32768] }));
    }) as unknown as typeof fetch;
    const r = await entropy(2, 'https://api.quantumnumbers.anu.edu.au', f, 'k-123');
    expect(seen?.get('x-api-key')).toBe('k-123');
    expect(r.values).toEqual([0, 0.5]);
    expect(r.source).toMatch(/ANU/);
  });

  it('defaults to the keyed endpoint when only the key is set', async () => {
    const { loadConfig } = await import('../src/config.js');
    expect(loadConfig({ NOXIUM_QRNG_API_KEY: 'x' }).qrngUrl).toBe('https://api.quantumnumbers.anu.edu.au');
    expect(loadConfig({}).qrngApiKey).toBeUndefined();
  });
});

describe('x402 hardening (audit M5)', () => {
  it('ignores options in another scheme or on another chain', async () => {
    const { chooseRequirement: choose, parseChallenge: parse } = await import('../src/tools/x402.js');
    const USDG = '0x0000000000000000000000000000000000000Ab1' as `0x${string}`;
    const ch = parse({ x402Version: 1, accepts: [{ scheme: 'noxium-vault', network: 'eip155:1', maxAmountRequired: '1', payTo: '0x0000000000000000000000000000000000000003', asset: USDG }] });
    expect(choose(ch, { usdg: USDG, chainId: 4663, maxAmount: 10n, remaining: 10n })).toHaveProperty('error');
  });

  it('refuses local and private addresses', async () => {
    const { assertPublicUrl } = await import('../src/tools/x402.js');
    for (const u of ['http://127.0.0.1:3101/x', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'file:///etc/passwd']) {
      await expect(assertPublicUrl(u)).rejects.toThrow();
    }
    await expect(assertPublicUrl('http://rebind.example/', async () => ['8.8.8.8', '127.0.0.1'])).rejects.toThrow(/private/);
    await expect(assertPublicUrl('https://api.example.com/', async () => ['93.184.216.34'])).resolves.toBeUndefined();
  });

  it('remembers a payment so the same resource is not paid twice', async () => {
    const { PaymentLedger } = await import('../src/tools/x402.js');
    const l = new PaymentLedger(join(mkdtempSync(join(tmpdir(), 'nx-')), 'p.json'));
    expect(l.get('k')).toBeUndefined();
    l.put('k', { txHash: '0x01', header: 'h', at: Math.floor(Date.now() / 1000) });
    expect(l.get('k')?.txHash).toBe('0x01');
    expect(l.get('k', 0)).toBeUndefined();
  });
});
