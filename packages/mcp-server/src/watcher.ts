/**
 * Guardian watcher: a long-running loop that gathers on-chain/off-chain signals,
 * applies the same fixed rules as `pq_guardian_evacuate assess`, and fires the
 * pre-armed evacuation order once when a critical condition persists.
 *
 * The order can only pay the vault's cold address, so a compromised watcher can at
 * worst evacuate early; it can never redirect funds.
 */
import { getAddress, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { assess, DEFAULT_THRESHOLDS, type Assessment, type Observations, type StoredOrder, type Thresholds } from './tools/guardian.js';

export type Monitor =
  | { type: 'price-feeds'; name: string; primary: Address; reference: Address; maxStalenessSec?: number }
  | { type: 'balance'; name: string; holder: Address; token?: Address | 'native'; windowSec?: number; usdPerToken?: number }
  | { type: 'paused'; name: string; target: Address }
  | { type: 'defillama'; name: string; slug: string; windowSec?: number };

export interface WatchConfig {
  intervalSec: number;
  /** Consecutive critical ticks required before firing (filters one-block glitches). */
  confirmations: number;
  thresholds: Thresholds;
  monitors: Monitor[];
}

export function parseWatchConfig(json: unknown): WatchConfig {
  const j = (json ?? {}) as Record<string, unknown>;
  const monitors = (j.monitors as Monitor[] | undefined) ?? [];
  if (!Array.isArray(monitors) || monitors.length === 0) throw new Error('watch config needs at least one monitor');
  for (const m of monitors) {
    if (!m || typeof m !== 'object' || !('type' in m)) throw new Error('every monitor needs a type');
    const addr = (v: unknown, f: string) => {
      if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`monitor "${m.name}": ${f} must be an address`);
      return getAddress(v);
    };
    if (m.type === 'price-feeds') {
      m.primary = addr(m.primary, 'primary');
      m.reference = addr(m.reference, 'reference');
    } else if (m.type === 'balance') {
      m.holder = addr(m.holder, 'holder');
      if (m.token && m.token !== 'native') m.token = addr(m.token, 'token');
    } else if (m.type === 'paused') {
      m.target = addr(m.target, 'target');
    } else if (m.type === 'defillama') {
      if (!/^[a-z0-9.-]+$/i.test(m.slug ?? '')) throw new Error(`monitor "${m.name}": bad DefiLlama slug`);
    } else {
      throw new Error(`unknown monitor type ${(m as { type: string }).type}`);
    }
  }
  // Numbers are validated strictly: NaN or null here would make every comparison fire (audit M3).
  const num = (v: unknown, name: string, min: number, fallback: number) => {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`${name} must be a number >= ${min}`);
    return v;
  };
  const t = (j.thresholds ?? {}) as Record<string, unknown>;
  if (typeof t !== 'object' || Array.isArray(t)) throw new Error('thresholds must be an object');
  for (const k of Object.keys(t)) if (!(k in DEFAULT_THRESHOLDS)) throw new Error(`unknown threshold ${k}`);
  const thresholds = Object.fromEntries(
    Object.entries(DEFAULT_THRESHOLDS).map(([k, d]) => [k, num(t[k], `thresholds.${k}`, Number.MIN_VALUE, d as number)]),
  ) as unknown as Thresholds;
  for (const m of monitors) {
    if ('windowSec' in m && m.windowSec !== undefined) num(m.windowSec, `${m.name}.windowSec`, 60, 3600);
    if (m.type === 'price-feeds' && m.maxStalenessSec !== undefined) num(m.maxStalenessSec, `${m.name}.maxStalenessSec`, 1, 0);
    if (m.type === 'balance' && m.usdPerToken !== undefined) num(m.usdPerToken, `${m.name}.usdPerToken`, Number.MIN_VALUE, 0);
  }
  const confirmations = num(j.confirmations, 'confirmations', 1, 2);
  if (!Number.isInteger(confirmations)) throw new Error('confirmations must be a whole number');
  return { intervalSec: num(j.intervalSec, 'intervalSec', 5, 60), confirmations, thresholds, monitors };
}

const aggAbi = parseAbi(['function decimals() view returns (uint8)', 'function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const pausedAbi = parseAbi(['function paused() view returns (bool)']);
const erc20Abi = parseAbi(['function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)']);

export interface Deps {
  pub: Pick<PublicClient, 'readContract' | 'getBalance' | 'getBlock'>;
  fetch: typeof fetch;
  now: () => number; // seconds
}

interface Sample {
  t: number;
  v: number;
}

export interface Reading {
  monitor: string;
  ok: boolean;
  detail: string;
}

/** Keeps a sliding window of samples per monitor and turns readings into Observations. */
export class SignalCollector {
  private history = new Map<string, Sample[]>();

  constructor(private deps: Deps) {}

  /**
   * Drop of `v` against the MEDIAN of earlier samples in the window. A median ignores a one-sample
   * spike (glitch or a flash deposit into a watched pool), which a peak would not (audit M2).
   * Needs 3 earlier samples before it reports anything.
   */
  private pushAndDrop(key: string, v: number, windowSec: number): { dropPct: number; dropAbs: number } {
    const now = this.deps.now();
    const prior = (this.history.get(key) ?? []).filter((s) => now - s.t <= windowSec);
    this.history.set(key, [...prior, { t: now, v }]);
    if (prior.length < 3) return { dropPct: 0, dropAbs: 0 };
    const sorted = prior.map((s) => s.v).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const base = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    if (base <= 0 || v >= base) return { dropPct: 0, dropAbs: 0 };
    return { dropPct: ((base - v) / base) * 100, dropAbs: base - v };
  }

  private async price(feed: Address): Promise<{ price: number; updatedAt: number }> {
    const [dec, round] = await Promise.all([
      this.deps.pub.readContract({ address: feed, abi: aggAbi, functionName: 'decimals' }),
      this.deps.pub.readContract({ address: feed, abi: aggAbi, functionName: 'latestRoundData' }),
    ]);
    return { price: Number(round[1]) / 10 ** Number(dec), updatedAt: Number(round[3]) };
  }

  async collect(monitors: Monitor[]): Promise<{ observations: Observations; readings: Reading[] }> {
    const o: Observations = {};
    const readings: Reading[] = [];
    const max = (k: 'oracleDeviationPct' | 'tvlDropPct' | 'unexpectedOutflowUsd', v: number) => {
      o[k] = Math.max(o[k] ?? 0, Number(v.toFixed(4)));
    };
    for (const m of monitors) {
      try {
        if (m.type === 'price-feeds') {
          const [a, b] = await Promise.all([this.price(m.primary), this.price(m.reference)]);
          // a broken or stale feed is a data problem, not evidence of an exploit: degrade + alert, don't fire
          if (a.price <= 0 || b.price <= 0) throw new Error('feed returned a non-positive price');
          const stale = m.maxStalenessSec ? [a, b].some((p) => this.deps.now() - p.updatedAt > m.maxStalenessSec!) : false;
          if (stale) throw new Error(`STALE feed (older than ${m.maxStalenessSec}s)`);
          const dev = (Math.abs(a.price - b.price) / b.price) * 100;
          max('oracleDeviationPct', dev);
          readings.push({ monitor: m.name, ok: true, detail: `primary ${a.price} vs reference ${b.price}: ${dev.toFixed(2)}%` });
        } else if (m.type === 'balance') {
          const native = !m.token || m.token === 'native';
          const [raw, dec] = native
            ? [await this.deps.pub.getBalance({ address: m.holder }), 18]
            : await Promise.all([
                this.deps.pub.readContract({ address: m.token as Address, abi: erc20Abi, functionName: 'balanceOf', args: [m.holder] }),
                this.deps.pub.readContract({ address: m.token as Address, abi: erc20Abi, functionName: 'decimals' }),
              ]);
          const v = Number(raw) / 10 ** Number(dec);
          const d = this.pushAndDrop(`bal:${m.name}`, v, m.windowSec ?? 3600);
          max('tvlDropPct', d.dropPct);
          if (m.usdPerToken) max('unexpectedOutflowUsd', d.dropAbs * m.usdPerToken);
          readings.push({ monitor: m.name, ok: true, detail: `balance ${v} (down ${d.dropPct.toFixed(2)}% from window peak)` });
        } else if (m.type === 'paused') {
          const p = await this.deps.pub.readContract({ address: m.target, abi: pausedAbi, functionName: 'paused' });
          if (p) o.protocolPaused = true;
          readings.push({ monitor: m.name, ok: true, detail: p ? 'PAUSED' : 'running' });
        } else if (m.type === 'defillama') {
          const r = await this.deps.fetch(`https://api.llama.fi/tvl/${m.slug}`, { signal: AbortSignal.timeout(10_000) });
          if (!r.ok) throw new Error(`DefiLlama HTTP ${r.status}`);
          const v = Number(await r.text());
          if (!Number.isFinite(v)) throw new Error('DefiLlama returned a non-number');
          const d = this.pushAndDrop(`llama:${m.slug}`, v, m.windowSec ?? 3600);
          max('tvlDropPct', d.dropPct); // absolute TVL moves are market noise for large protocols
          readings.push({ monitor: m.name, ok: true, detail: `TVL $${Math.round(v).toLocaleString('en-US')} (down ${d.dropPct.toFixed(2)}%)` });
        }
      } catch (e) {
        // A failing source never triggers on its own: it is reported, not assumed hostile.
        readings.push({ monitor: m.name, ok: false, detail: (e as Error).message.split('\n')[0] });
      }
    }
    return { observations: o, readings };
  }
}

export interface Firing {
  fire: (order: StoredOrder['order']) => Promise<Hex>;
  /** Returns why firing is impossible right now, or null if it can proceed. */
  precheck: () => Promise<string | null>;
}

export interface TickResult {
  at: number;
  observations: Observations;
  readings: Reading[];
  assessment: Assessment;
  streak: number;
  action: 'none' | 'armed-waiting' | 'fired' | 'blocked' | 'dry-run' | 'already-fired';
  /** consecutive ticks in which at least one monitor could not be read */
  degradedStreak: number;
  txHash?: Hex;
  reason?: string;
}

export class GuardianWatcher {
  private streak = 0;
  private degraded = 0;
  private fired = false;
  private collector: SignalCollector;

  constructor(
    private cfg: WatchConfig,
    deps: Deps,
    private order: StoredOrder,
    private firing: Firing,
    private opts: { dryRun?: boolean } = {},
    private now: () => number = deps.now,
  ) {
    this.collector = new SignalCollector(deps);
  }

  get hasFired() {
    return this.fired;
  }

  async tick(): Promise<TickResult> {
    const { observations, readings } = await this.collector.collect(this.cfg.monitors);
    const assessment = assess(observations, this.cfg.thresholds);
    this.degraded = readings.some((r) => !r.ok) ? this.degraded + 1 : 0;
    const base = { at: this.now(), observations, readings, assessment, degradedStreak: this.degraded };
    if (this.fired) return { ...base, streak: this.streak, action: 'already-fired' };
    this.streak = assessment.evacuate ? this.streak + 1 : 0;
    if (!assessment.evacuate) return { ...base, streak: 0, action: 'none' };
    if (this.streak < this.cfg.confirmations) return { ...base, streak: this.streak, action: 'armed-waiting' };
    if (this.opts.dryRun) return { ...base, streak: this.streak, action: 'dry-run' };
    const blocked = await this.firing.precheck();
    if (blocked) return { ...base, streak: this.streak, action: 'blocked', reason: blocked };
    const txHash = await this.firing.fire(this.order.order);
    this.fired = true;
    return { ...base, streak: this.streak, action: 'fired', txHash };
  }
}

// ------------------------------------------------------------------ queued withdrawals
export interface QueuedWithdrawal {
  id: bigint;
  token: Address;
  to: Address;
  amount: bigint;
  readyAt: number;
}

/**
 * Reports withdrawals the vault has queued (anything not sent to the cold address waits 24h).
 * A queued withdrawal the owner did not make means the master key is stolen: lock the vault
 * before `readyAt` and it can never execute.
 */
export class WithdrawalWatch {
  private seen = 0n;

  constructor(private read: <T>(fn: string, args?: unknown[]) => Promise<T>) {}

  async check(): Promise<QueuedWithdrawal[]> {
    const next = await this.read<bigint>('nextWithdrawalId');
    const found: QueuedWithdrawal[] = [];
    for (let id = this.seen; id < next; id++) {
      const p = await this.read<readonly [Address, bigint, Address, bigint, bigint, bigint]>('pendingWithdrawals', [id]);
      if (Number(p[1]) !== 0) found.push({ id, token: p[0], readyAt: Number(p[1]), to: p[2], amount: p[5] });
    }
    this.seen = next;
    return found;
  }
}
