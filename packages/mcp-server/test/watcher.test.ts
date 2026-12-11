import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAddress, keccak256, parseAbi, toBytes, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { actionDigest, commitments, deriveVaultKeys, evacuationOrderHash, noxiumVaultAbi, SCHEME, signDigest, type ActionParams } from '@noxium/vault';
import { ANVIL_KEYS, deploy, mockUsdgAbi, mockVerifierAbi, startAnvil } from '../../offline-vault/test/anvil.js';
import { GuardianWatcher, parseWatchConfig, SignalCollector, type Deps, type Firing } from '../src/watcher.js';
import type { StoredOrder } from '../src/tools/guardian.js';

const A = (n: number) => getAddress(`0x${n.toString(16).padStart(40, '0')}`);
const ORDER: StoredOrder = { orderHash: '0x01', order: { coldAddress: A(0xc01d), tokens: [], includeNative: false, policyVersion: 1n, salt: '0x00' } };

/** Fake chain: prices by feed address, paused flags, balances; `t` is the clock. */
function fakeDeps(state: { prices: Record<string, number>; paused?: Record<string, boolean>; bal?: Record<string, bigint>; t: number }, llama?: () => number): Deps {
  return {
    now: () => state.t,
    fetch: (async () => new Response(String(llama ? llama() : 0))) as unknown as typeof fetch,
    pub: {
      readContract: (async ({ address, functionName, args }: { address: Address; functionName: string; args?: unknown[] }) => {
        if (functionName === 'decimals') return 8;
        if (functionName === 'latestRoundData') return [1n, BigInt(Math.round(state.prices[address] * 1e8)), 0n, BigInt(state.t), 1n];
        if (functionName === 'paused') return !!state.paused?.[address];
        if (functionName === 'balanceOf') return state.bal?.[String(args?.[0])] ?? 0n;
        throw new Error(`unexpected ${functionName}`);
      }) as never,
      getBalance: (async () => 0n) as never,
      getBlock: (async () => ({})) as never,
    },
  };
}

function firingSpy(block: string | null = null): Firing & { calls: number } {
  const f = {
    calls: 0,
    precheck: async () => block,
    fire: async () => {
      f.calls++;
      return '0xfeed' as const;
    },
  };
  return f;
}

describe('watch config', () => {
  it('validates monitors and fills defaults', () => {
    const c = parseWatchConfig({ monitors: [{ type: 'paused', name: 'pool', target: A(5).toLowerCase() }] });
    expect(c.intervalSec).toBe(60);
    expect(c.confirmations).toBe(2);
    expect(c.thresholds.oracleDeviationPct).toBe(25);
    expect((c.monitors[0] as { target: string }).target).toBe(A(5));
  });
  it('rejects bad input', () => {
    expect(() => parseWatchConfig({ monitors: [] })).toThrow(/at least one/);
    expect(() => parseWatchConfig({ monitors: [{ type: 'paused', name: 'x', target: 'nope' }] })).toThrow(/address/);
    expect(() => parseWatchConfig({ monitors: [{ type: 'warp', name: 'x' }] })).toThrow(/unknown monitor/);
    expect(() => parseWatchConfig({ monitors: [{ type: 'defillama', name: 'x', slug: '../etc' }] })).toThrow(/slug/);
  });
});

describe('signal collector', () => {
  it('measures oracle deviation between two feeds', async () => {
    const s = { prices: { [A(1)]: 130, [A(2)]: 100 }, t: 1000 };
    const { observations } = await new SignalCollector(fakeDeps(s)).collect([{ type: 'price-feeds', name: 'eth', primary: A(1), reference: A(2) }]);
    expect(observations.oracleDeviationPct).toBe(30);
  });
  it('tracks balance drop from the window median and prices the outflow', async () => {
    const s = { prices: {}, bal: { [A(9)]: 1_000_000_000n }, t: 0 };
    const c = new SignalCollector(fakeDeps(s));
    const m = [{ type: 'balance' as const, name: 'pool', holder: A(9), token: A(3), windowSec: 600, usdPerToken: 1 }];
    for (let i = 0; i < 3; i++) {
      s.t = i * 10;
      await c.collect(m);
    }
    s.bal[A(9)] = 400_000_000n; // 10 -> 4 tokens (the fake reports 8 decimals)
    s.t = 60;
    const { observations } = await c.collect(m);
    expect(observations.tvlDropPct).toBe(60);
    expect(observations.unexpectedOutflowUsd).toBe(6);
  });
  it('forgets samples older than the window', async () => {
    const s = { prices: {}, bal: { [A(9)]: 1000n }, t: 0 };
    const c = new SignalCollector(fakeDeps(s));
    const m = [{ type: 'balance' as const, name: 'pool', holder: A(9), token: A(3), windowSec: 100 }];
    for (let i = 0; i < 3; i++) await c.collect(m);
    s.bal[A(9)] = 100n;
    s.t = 500;
    expect((await c.collect(m)).observations.tvlDropPct).toBe(0);
  });
  it('reads DefiLlama TVL', async () => {
    let tvl = 1_000_000;
    const c = new SignalCollector(fakeDeps({ prices: {}, t: 0 }, () => tvl));
    const m = [{ type: 'defillama' as const, name: 'proto', slug: 'some-protocol' }];
    for (let i = 0; i < 3; i++) await c.collect(m);
    tvl = 500_000;
    const { observations } = await c.collect(m);
    expect(observations.tvlDropPct).toBe(50);
    expect(observations.unexpectedOutflowUsd).toBeUndefined(); // absolute TVL moves are not an outflow signal
  });
  it('ignores a one-sample spike (median baseline, audit M2)', async () => {
    let tvl = 1_000_000;
    const c = new SignalCollector(fakeDeps({ prices: {}, t: 0 }, () => tvl));
    const m = [{ type: 'defillama' as const, name: 'proto', slug: 'p' }];
    for (let i = 0; i < 3; i++) await c.collect(m);
    tvl = 5_000_000; // flash deposit / glitch
    await c.collect(m);
    tvl = 1_000_000;
    for (let i = 0; i < 3; i++) expect((await c.collect(m)).observations.tvlDropPct ?? 0).toBe(0);
  });
  it('a stale or zero-price feed degrades instead of triggering (audit M3)', async () => {
    const s = { prices: { [A(1)]: 0, [A(2)]: 2000 }, t: 0 };
    const r = await new SignalCollector(fakeDeps(s)).collect([{ type: 'price-feeds', name: 'eth', primary: A(1), reference: A(2) }]);
    expect(r.observations.oracleDeviationPct).toBeUndefined();
    expect(r.readings[0].ok).toBe(false);
  });
  it('a failing source is reported but never triggers', async () => {
    const deps = fakeDeps({ prices: {}, t: 0 });
    deps.pub.readContract = (async () => {
      throw new Error('rpc down');
    }) as never;
    const { observations, readings } = await new SignalCollector(deps).collect([{ type: 'paused', name: 'pool', target: A(5) }]);
    expect(observations).toEqual({});
    expect(readings[0]).toMatchObject({ ok: false, detail: 'rpc down' });
  });
});

describe('watch config validation (audit M3)', () => {
  const mon = [{ type: 'paused', name: 'p', target: A(5) }];
  it('rejects values that would make every comparison fire', () => {
    expect(() => parseWatchConfig({ confirmations: 'two', monitors: mon })).toThrow(/confirmations/);
    expect(() => parseWatchConfig({ intervalSec: 'x', monitors: mon })).toThrow(/intervalSec/);
    expect(() => parseWatchConfig({ thresholds: { tvlDropPct: null }, monitors: mon })).toThrow(/tvlDropPct/);
    expect(() => parseWatchConfig({ thresholds: { typo: 5 }, monitors: mon })).toThrow(/unknown threshold/);
    expect(() => parseWatchConfig({ confirmations: 1.5, monitors: mon })).toThrow(/whole number/);
  });
});

describe('guardian watcher', () => {
  const cfg = parseWatchConfig({ confirmations: 2, monitors: [{ type: 'price-feeds', name: 'eth', primary: A(1), reference: A(2) }] });

  it('needs consecutive critical ticks, then fires exactly once', async () => {
    const s = { prices: { [A(1)]: 100, [A(2)]: 100 }, t: 0 };
    const f = firingSpy();
    const w = new GuardianWatcher(cfg, fakeDeps(s), ORDER, f);
    expect((await w.tick()).action).toBe('none');
    s.prices[A(1)] = 150;
    expect((await w.tick()).action).toBe('armed-waiting');
    s.prices[A(1)] = 100; // glitch resolved: streak resets
    expect((await w.tick()).action).toBe('none');
    s.prices[A(1)] = 150;
    expect((await w.tick()).action).toBe('armed-waiting');
    const r = await w.tick();
    expect(r.action).toBe('fired');
    expect(r.txHash).toBe('0xfeed');
    expect((await w.tick()).action).toBe('already-fired');
    expect(f.calls).toBe(1);
  });

  it('dry run never fires', async () => {
    const f = firingSpy();
    const w = new GuardianWatcher({ ...cfg, confirmations: 1 }, fakeDeps({ prices: { [A(1)]: 200, [A(2)]: 100 }, t: 0 }), ORDER, f, { dryRun: true });
    expect((await w.tick()).action).toBe('dry-run');
    expect(f.calls).toBe(0);
  });

  it('reports a blocked precheck instead of sending', async () => {
    const f = firingSpy('evacuation order is not armed on-chain');
    const w = new GuardianWatcher({ ...cfg, confirmations: 1 }, fakeDeps({ prices: { [A(1)]: 200, [A(2)]: 100 }, t: 0 }), ORDER, f);
    const r = await w.tick();
    expect(r.action).toBe('blocked');
    expect(r.reason).toMatch(/not armed/);
    expect(f.calls).toBe(0);
  });
});

// --------------------------------------------------------------- real chain
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const COLD = getAddress('0x00000000000000000000000000000000000c01d0');
const GUARD = privateKeyToAccount(ANVIL_KEYS[2]);
const aggAbi = parseAbi(['function set(int256)']);

describe('guardian watcher on anvil', () => {
  let env: Awaited<ReturnType<typeof startAnvil>>;
  let vault: Address, verifier: Address, usdg: Address, feedA: Address, feedB: Address;
  const keys = deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65);
  const C = commitments(keys);
  const send = async (hash: Promise<`0x${string}`>) => env.pub.waitForTransactionReceipt({ hash: await hash });

  async function admin(p: ActionParams, fn: string, args: unknown[]) {
    const [nonce, policy] = await Promise.all([
      env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'actionNonce' }),
      env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
    ]);
    const s = signDigest(SCHEME.ML_DSA_65, keys.master, actionDigest({ chainId: 31337n, vault, actionNonce: nonce, policyVersion: BigInt(policy) }, p));
    await send(env.wallet(0).writeContract({ address: verifier, abi: mockVerifierAbi, functionName: 'approve', args: [s.scheme, s.keyCommitment, s.digest] }));
    await send(env.wallet(0).writeContract({ address: vault, abi: noxiumVaultAbi, functionName: fn, args } as never));
  }

  let order: StoredOrder;
  beforeAll(async () => {
    env = await startAnvil(21545 + Math.floor(Math.random() * 1000));
    verifier = await deploy(env, 'MockPQVerifier.sol', 'MockPQVerifier');
    usdg = await deploy(env, 'MockUSDG.sol', 'MockUSDG');
    vault = await deploy(env, 'NoxiumVault.sol', 'NoxiumVault', [verifier, usdg, C.masterKey, C.recoveryKey, C.duressKey, COLD, 0]);
    feedA = await deploy(env, 'MockAggregator.sol', 'MockAggregator', [8, 3000_00000000n]);
    feedB = await deploy(env, 'MockAggregator.sol', 'MockAggregator', [8, 3000_00000000n]);
    await send(env.wallet(0).writeContract({ address: usdg, abi: mockUsdgAbi, functionName: 'mint', args: [vault, 75_000_000n] }));
    await admin({ action: 'SET_GUARDIAN', guardian: GUARD.address, enabled: true }, 'setGuardian', [GUARD.address, true, '0x']);
    const o = { coldAddress: COLD, tokens: [usdg], includeNative: false, policyVersion: 1n, salt: keccak256(toBytes('watcher')) };
    const orderHash = evacuationOrderHash({ chainId: 31337n, vault }, o);
    await admin({ action: 'ARM_EVACUATION', orderHash }, 'armEvacuation', [o, '0x']);
    order = { order: o, orderHash };
  }, 120_000);

  afterAll(() => env?.stop());

  it('detects real feed drift and moves funds to the cold wallet', async () => {
    const wallet = env.wallet(2);
    const read = <T>(functionName: string, args: unknown[] = []) => env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName, args } as never) as Promise<T>;
    const w = new GuardianWatcher(
      parseWatchConfig({ confirmations: 2, monitors: [{ type: 'price-feeds', name: 'eth/usd', primary: feedA, reference: feedB }] }),
      { pub: env.pub, fetch, now: () => Math.floor(Date.now() / 1000) },
      order,
      {
        precheck: async () => ((await read<boolean>('armedEvacuations', [order.orderHash])) ? null : 'not armed'),
        fire: async (o) => {
          const hash = await wallet.writeContract({ address: vault, abi: noxiumVaultAbi, functionName: 'triggerEvacuation', args: [o] } as never);
          await env.pub.waitForTransactionReceipt({ hash });
          return hash;
        },
      },
    );
    expect((await w.tick()).action).toBe('none');
    await send(env.wallet(0).writeContract({ address: feedA, abi: aggAbi, functionName: 'set', args: [1200_00000000n] })); // -60%
    expect((await w.tick()).action).toBe('armed-waiting');
    const r = await w.tick();
    expect(r.action).toBe('fired');
    expect(r.observations.oracleDeviationPct).toBe(60);
    expect(await env.pub.readContract({ address: usdg, abi: mockUsdgAbi, functionName: 'balanceOf', args: [COLD] })).toBe(75_000_000n);
    expect(await read<boolean>('lockedDown')).toBe(true);
  }, 60_000);
});

describe('withdrawal watch (24h timelock)', () => {
  it('reports each queued withdrawal once and skips executed ones', async () => {
    const { WithdrawalWatch } = await import('../src/watcher.js');
    const store: Record<string, readonly unknown[]> = {
      '0': [A(3), 1_900_000_000n, A(7), 0n, 0n, 5n],
      '1': [A(3), 0n, '0x0000000000000000000000000000000000000000', 0n, 0n, 0n], // already executed
    };
    let next = 2n;
    const read = (async (fn: string, args?: unknown[]) => (fn === 'nextWithdrawalId' ? next : store[String(args?.[0])])) as never;
    const w = new WithdrawalWatch(read);
    const first = await w.check();
    expect(first.map((x) => x.id)).toEqual([0n]);
    expect(first[0]).toMatchObject({ to: A(7), amount: 5n, readyAt: 1_900_000_000 });
    expect(await w.check()).toEqual([]);
    store['2'] = [A(3), 1_900_000_100n, A(8), 0n, 0n, 9n];
    next = 3n;
    expect((await w.check()).map((x) => x.id)).toEqual([2n]);
  });
});
