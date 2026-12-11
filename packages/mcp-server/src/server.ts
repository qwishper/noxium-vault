import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { formatUnits, getAddress, type Address, type Hex } from 'viem';
import { erc20Abi, evacuationOrderHash, noxiumVaultAbi } from '@noxium/vault';
import { clients, requireVault, type Config } from './config.js';
import { scanExposure } from './tools/exposure.js';
import { entropy, runQaoa, sliceOrder } from './tools/qaoa.js';
import { MemoryStore } from './tools/memory.js';
import { assertPublicUrl, chooseRequirement, memoFor, parseChallenge, PaymentLedger, paymentHeader, usdg } from './tools/x402.js';
import { join } from 'node:path';
import { assess, DEFAULT_THRESHOLDS, loadOrder } from './tools/guardian.js';

type Fetch = typeof fetch;

const ok = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) }],
});
const fail = (msg: string) => ({ content: [{ type: 'text' as const, text: `Error: ${msg}` }], isError: true });

async function guard<T>(fn: () => Promise<T>) {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(e instanceof Error ? e.message.split('\n')[0] : String(e));
  }
}

export function createServer(cfg: Config, deps: { fetch?: Fetch } = {}) {
  const f = deps.fetch ?? fetch;
  const server = new McpServer({ name: 'noxium', version: '0.1.0' });
  const memory = new MemoryStore(cfg.home, process.env.NOXIUM_MEMORY_PUBKEY as Hex | undefined);

  // ------------------------------------------------------------------ pq_scan_exposure
  server.registerTool(
    'pq_scan_exposure',
    {
      title: 'Quantum exposure scan',
      description:
        'Check whether an EVM or Bitcoin address has already published its public key on-chain (and is therefore exposed to a future quantum attacker).',
      inputSchema: { address: z.string().describe('0x EVM address or mainnet Bitcoin address') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ address }) => guard(() => scanExposure(address, cfg.scanRpcs, f)),
  );

  // ------------------------------------------------------------------ pq_qaoa_optimize
  server.registerTool(
    'pq_qaoa_optimize',
    {
      title: 'QAOA portfolio selection + QRNG order slicing',
      description:
        'Select `budget` assets with a simulated QAOA circuit (exact statevector, compared against the classical optimum). Optionally produce a randomised TWAP schedule whose sizes and timings come from a quantum RNG. Returns a plan only; nothing is executed.',
      inputSchema: {
        assets: z
          .array(z.object({ symbol: z.string(), expectedReturn: z.number(), volatility: z.number().positive() }))
          .min(2)
          .max(14),
        budget: z.number().int().min(1),
        riskAversion: z.number().min(0).optional(),
        correlation: z.number().min(-0.99).max(0.99).optional(),
        layers: z.number().int().min(1).max(4).optional(),
        slicing: z
          .object({ totalUsdg: z.number().positive(), chunks: z.number().int().min(1).max(64), windowMinutes: z.number().int().min(1).max(10080) })
          .optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guard(async () => {
        const result = runQaoa(args);
        let schedule;
        if (args.slicing) {
          const e = await entropy(args.slicing.chunks * 2, cfg.qrngUrl, f, cfg.qrngApiKey);
          const perAsset = Object.entries(result.weights).map(([symbol, w]) => ({
            symbol,
            slices: sliceOrder(+(args.slicing!.totalUsdg * w).toFixed(6), args.slicing!.chunks, args.slicing!.windowMinutes, e.values),
          }));
          schedule = { entropySource: e.source, perAsset };
        }
        return { ...result, schedule, execution: 'none (plan only)' };
      }),
  );

  // ------------------------------------------------------------------ pq_encrypt_memory
  server.registerTool(
    'pq_encrypt_memory',
    {
      title: 'Post-quantum encrypted memory',
      description:
        'Store and recall private notes encrypted with ML-KEM-768 + AES-256-GCM. mode "agent" can be read back by this agent; mode "vault" is sealed to the offline vault key and can only be opened by its owner.',
      inputSchema: {
        action: z.enum(['write', 'read', 'list']),
        name: z.string().optional(),
        text: z.string().max(200_000).optional(),
        mode: z.enum(['agent', 'vault']).optional(),
      },
    },
    ({ action, name, text, mode }) =>
      guard(async () => {
        if (action === 'list') return memory.list();
        if (!name) throw new Error('name is required');
        if (action === 'read') return { name, text: memory.read(name) };
        if (text === undefined) throw new Error('text is required for write');
        return memory.write(name, text, mode ?? 'agent');
      }),
  );

  // ------------------------------------------------------------------ pq_pay_x402
  server.registerTool(
    'pq_pay_x402',
    {
      title: 'Pay an HTTP 402 invoice from the vault',
      description:
        'Fetch a URL; if it answers 402 Payment Required (x402), pay the quoted USDG price from the vault via agentPay (bounded by the on-chain daily cap and by maxAmountUsdg), then retry with the payment proof. Set dryRun to only get the quote.',
      inputSchema: {
        url: z.string().url(),
        method: z.enum(['GET', 'POST']).optional(),
        body: z.string().optional(),
        maxAmountUsdg: z.number().positive(),
        dryRun: z.boolean().optional(),
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    ({ url, method, body, maxAmountUsdg, dryRun }) =>
      guard(async () => {
        if (!cfg.allowPrivateUrls) await assertPublicUrl(url);
        const init: RequestInit = { method: method ?? 'GET', body, headers: body ? { 'content-type': 'application/json' } : undefined, redirect: 'manual' };
        const ledger = new PaymentLedger(join(cfg.home, 'x402-payments.json'));
        const first = await f(url, init);
        if (first.status !== 402) return { paid: false, status: first.status, body: (await first.text()).slice(0, 20_000) };

        const challenge = parseChallenge(await first.json());
        const vault = requireVault(cfg);
        const { pub, wallet, account } = clients(cfg);
        if (!wallet || !account) throw new Error('NOXIUM_SESSION_KEY is not set: the agent has no session key');
        const [asset, remaining] = await Promise.all([
          pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'usdg' }),
          pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'remainingAllowance', args: [account.address] }),
        ]);
        const choice = chooseRequirement(challenge, { usdg: asset, chainId: cfg.chainId, maxAmount: usdg(maxAmountUsdg), remaining });
        if ('error' in choice) return { paid: false, reason: choice.error, challenge };
        const ledgerKey = new URL(url).origin + '|' + (choice.req.resource ?? url);
        const previous = ledger.get(ledgerKey);
        if (previous) {
          // already paid for this resource in the last 24h: present that payment again instead of paying twice
          const again = await f(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), 'X-PAYMENT': previous.header } });
          if (again.status !== 402) return { paid: false, reusedPayment: previous.txHash, status: again.status, body: (await again.text()).slice(0, 20_000) };
          return { paid: false, reason: `already paid for this resource (${previous.txHash}) and the merchant still asks for payment; refusing to pay again` };
        }
        const quote = { payTo: choice.payTo, priceUsdg: formatUnits(choice.amount, 6), remainingTodayUsdg: formatUnits(remaining, 6), resource: choice.req.resource ?? url };
        if (dryRun) return { paid: false, dryRun: true, quote };

        const txHash = await wallet.writeContract({
          address: vault,
          abi: noxiumVaultAbi,
          functionName: 'agentPay',
          args: [choice.payTo, choice.amount, memoFor(choice.req.resource ?? url)],
          account,
          chain: wallet.chain,
        });
        const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
        if (receipt.status !== 'success') throw new Error(`agentPay reverted (${txHash})`);

        const header = paymentHeader({ network: choice.req.network, txHash, vault, agent: account.address, chainId: cfg.chainId });
        ledger.put(ledgerKey, { txHash, header, at: Math.floor(Date.now() / 1000) });
        const second = await f(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), 'X-PAYMENT': header } });
        return { paid: true, txHash, quote, status: second.status, receipt: second.headers.get('x-payment-response'), body: (await second.text()).slice(0, 20_000) };
      }),
  );

  // ------------------------------------------------------------------ pq_guardian_evacuate
  server.registerTool(
    'pq_guardian_evacuate',
    {
      title: 'Guardian: watch, lock down or evacuate',
      description:
        'status: vault and evacuation-order state. assess: apply fixed rules to observations you gathered (oracle deviation, TVL drop, pause, outflows). evacuate: fire the pre-armed, PQ-signed evacuation order (funds can only go to the cold address); requires confirm=true or a critical assessment. lockdown: freeze agent spending (confirm=true).',
      inputSchema: {
        action: z.enum(['status', 'assess', 'evacuate', 'lockdown']),
        observations: z
          .object({
            oracleDeviationPct: z.number().optional(),
            tvlDropPct: z.number().optional(),
            protocolPaused: z.boolean().optional(),
            unexpectedOutflowUsd: z.number().optional(),
            note: z.string().optional(),
          })
          .optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { destructiveHint: true },
    },
    ({ action, observations, confirm }) =>
      guard(async () => {
        // thresholds are fixed by the operator, never by the model (audit L3)
        const t = DEFAULT_THRESHOLDS;
        if (action === 'assess') return assess(observations ?? {}, t);

        const vault = requireVault(cfg);
        const { pub, wallet, account } = clients(cfg);
        const read = <T,>(functionName: string, args: unknown[] = []) =>
          pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName, args } as never) as Promise<T>;

        if (action === 'status') {
          const [lockedDown, policyVersion, coldAddress] = await Promise.all([read<boolean>('lockedDown'), read<bigint>('policyVersion'), read<Address>('coldAddress')]);
          const isGuardian = account ? await read<boolean>('guardians', [account.address]) : false;
          let order;
          if (cfg.evacOrderPath) {
            const o = loadOrder(cfg.evacOrderPath);
            // recompute the hash from the order itself: a stale or edited file must not look armed (audit L3)
            const computed = evacuationOrderHash({ chainId: BigInt(cfg.chainId), vault }, o.order);
            const hashMatches = computed.toLowerCase() === o.orderHash.toLowerCase();
            const armed = hashMatches && (await read<boolean>('armedEvacuations', [computed]));
            const balances = await Promise.all(
              o.order.tokens.map(async (t) => ({ token: t, balance: (await pub.readContract({ address: t, abi: erc20Abi, functionName: 'balanceOf', args: [vault] })).toString() })),
            );
            order = { orderHash: computed, fileHashMatches: hashMatches, armed, current: o.order.policyVersion === policyVersion && getAddress(o.order.coldAddress) === getAddress(coldAddress), balances };
          }
          return { vault, lockedDown, policyVersion, coldAddress, agent: account?.address, isGuardian, order };
        }

        if (!wallet || !account) throw new Error('NOXIUM_SESSION_KEY is not set');
        const verdict = observations ? assess(observations, t) : undefined;

        if (action === 'lockdown') {
          if (!confirm) return { done: false, reason: 'set confirm=true to lock the vault' };
          const hash = await wallet.writeContract({ address: vault, abi: noxiumVaultAbi, functionName: 'guardianLockdown', account, chain: wallet.chain });
          await pub.waitForTransactionReceipt({ hash });
          return { done: true, txHash: hash };
        }

        // evacuate
        if (!confirm && !verdict?.evacuate) return { done: false, reason: 'needs confirm=true or observations that cross a threshold', verdict };
        if (!cfg.evacOrderPath) throw new Error('NOXIUM_EVAC_ORDER (path to `noxium-vault evac` output) is not set');
        const { order, orderHash } = loadOrder(cfg.evacOrderPath);
        const hash = await wallet.writeContract({ address: vault, abi: noxiumVaultAbi, functionName: 'triggerEvacuation', args: [order], account, chain: wallet.chain });
        const receipt = await pub.waitForTransactionReceipt({ hash });
        return { done: receipt.status === 'success', txHash: hash, orderHash, sentTo: order.coldAddress, verdict };
      }),
  );

  return server;
}
