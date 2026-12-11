import { formatUnits, getAddress, keccak256, parseUnits, toBytes, type Address, type Hex } from 'viem';

/** x402 v1 payment requirement (subset). */
export interface PaymentRequirement {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  payTo: string;
  asset: string;
  resource?: string;
  description?: string;
  maxTimeoutSeconds?: number;
}

export interface X402Challenge {
  x402Version: number;
  accepts: PaymentRequirement[];
  error?: string;
}

export const NOXIUM_SCHEME = 'noxium-vault';

export function parseChallenge(body: unknown): X402Challenge {
  const b = body as Partial<X402Challenge>;
  if (!b || typeof b !== 'object' || !Array.isArray(b.accepts) || b.accepts.length === 0) throw new Error('response is not an x402 payment challenge');
  return { x402Version: Number(b.x402Version ?? 1), accepts: b.accepts, error: b.error };
}

/**
 * Pick a requirement this vault can settle: asset must be the vault's USDG and
 * the price must fit both the caller's limit and the on-chain allowance.
 */
export function chooseRequirement(
  ch: X402Challenge,
  opts: { usdg: Address; chainId: number; maxAmount: bigint; remaining: bigint },
): { req: PaymentRequirement; amount: bigint; payTo: Address } | { error: string } {
  const candidates = ch.accepts.filter((r) => {
    try {
      // only our scheme, on this chain, in the vault's asset
      return r.scheme === NOXIUM_SCHEME && r.network === `eip155:${opts.chainId}` && getAddress(r.asset) === getAddress(opts.usdg);
    } catch {
      return false;
    }
  });
  if (candidates.length === 0) return { error: `no payment option in scheme ${NOXIUM_SCHEME} on eip155:${opts.chainId} in the vault asset (USDG)` };
  const sorted = candidates.map((r) => ({ r, amount: BigInt(r.maxAmountRequired) })).sort((a, b) => (a.amount < b.amount ? -1 : 1));
  const best = sorted[0];
  if (best.amount > opts.maxAmount) return { error: `price ${formatUnits(best.amount, 6)} USDG exceeds your limit ${formatUnits(opts.maxAmount, 6)}` };
  if (best.amount > opts.remaining) return { error: `price ${formatUnits(best.amount, 6)} USDG exceeds today's on-chain allowance ${formatUnits(opts.remaining, 6)}` };
  return { req: best.r, amount: best.amount, payTo: getAddress(best.r.payTo) };
}

export function memoFor(resource: string): Hex {
  return keccak256(toBytes(`x402:${resource}`));
}

export function paymentHeader(p: { network: string; txHash: Hex; vault: Address; agent: Address; chainId: number }): string {
  return Buffer.from(
    JSON.stringify({ x402Version: 1, scheme: NOXIUM_SCHEME, network: p.network, payload: { chainId: p.chainId, txHash: p.txHash, vault: p.vault, agent: p.agent } }),
  ).toString('base64');
}

export const usdg = (s: string | number) => parseUnits(String(s), 6);

// ------------------------------------------------------------------ URL safety (audit M5)
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function privateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return privateV4(ip);
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  return v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}

/**
 * Refuses URLs that point at this machine or a private network (cloud metadata, local admin
 * panels), so a prompt-injected URL cannot read local services through the payment tool.
 */
export async function assertPublicUrl(url: string, resolve: (h: string) => Promise<string[]> = async (h) => (await lookup(h, { all: true })).map((r) => r.address)): Promise<void> {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('only http(s) URLs');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(host) ? [host] : await resolve(host);
  if (ips.length === 0 || ips.some(isPrivateAddress)) throw new Error(`refusing to fetch ${u.hostname}: it resolves to a private or local address`);
}

// ------------------------------------------------------------------ payment ledger (audit M5)
export interface PaidEntry {
  txHash: Hex;
  header: string;
  at: number;
}

/** Remembers what was paid for each (origin, resource) so a merchant that keeps answering 402 is not paid twice. */
export class PaymentLedger {
  constructor(private file: string) {}

  private read(): Record<string, PaidEntry> {
    if (!existsSync(this.file)) return {};
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  get(key: string, maxAgeSec = 86_400): PaidEntry | undefined {
    const e = this.read()[key];
    return e && Date.now() / 1000 - e.at < maxAgeSec ? e : undefined;
  }

  put(key: string, e: PaidEntry) {
    const all = this.read();
    all[key] = e;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(all, null, 2), { mode: 0o600 });
  }
}
