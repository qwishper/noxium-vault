import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { z } from 'zod';
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  getAddress,
  http,
  parseAbi,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { actionDigest, evacuationOrderHash, noxiumVaultAbi, nonceFunction, onchainProof, parseActionJson, parseOrderJson, toVaultCall, verifySignedDigest, type ActionParams, type EvacuationOrder, type SignedDigest } from '@noxium/vault';
import { runQaoa, entropy, sliceOrder } from '@noxium/mcp/qaoa';
import { memoFor, NOXIUM_SCHEME } from '@noxium/mcp/x402';
import { scanExposure } from '@noxium/mcp/exposure';

export interface ApiConfig {
  rpcUrl: string;
  chainId: number;
  /** relayer key that submits attestations (mock mode) */
  relayerKey?: Hex;
  /** onchain = the vault's verifier checks the PQ signature itself (SlhDsaPQVerifier); mock = attest on MockPQVerifier (testnet) */
  verifierMode: 'mock' | 'zk' | 'onchain';
  mockVerifier?: Address;
  /** demo x402 merchant */
  merchant?: Address;
  usdg?: Address;
  priceUsdg: bigint;
  qrngUrl?: string;
  qrngApiKey?: string;
  scanRpcs: { name: string; url: string }[];
  /** Vaults the relayer will spend gas on. Empty = the relayer sends nothing (audit H2). */
  vaultAllowlist?: Address[];
  /** Requests per minute per client for gas- or CPU-heavy routes (default 30). */
  rateLimitPerMin?: number;
  /** behind a local reverse proxy: take the client IP from X-Real-IP */
  trustProxy?: boolean;
}

const mockVerifierAbi = parseAbi(['function approve(uint8 scheme, bytes32 keyCommitment, bytes32 digest)']);
const erc20TransferAbi = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);

const hex = z.string().regex(/^0x[0-9a-fA-F]*$/);
const b32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
// exact FIPS 204/205 sizes: ML-DSA-65 pk 1952 / sig 3309, SLH-DSA-128s pk 32 / sig 7856 (audit M1)
const signedSchema = z
  .object({
    v: z.literal(1),
    scheme: z.union([z.literal(0), z.literal(1)]),
    keyCommitment: b32,
    digest: b32,
    publicKey: hex.max(2 + 2 * 1952),
    signature: hex.max(2 + 2 * 7856),
  })
  .refine((s) => (s.scheme === 0 ? s.publicKey.length === 2 + 2 * 1952 && s.signature.length === 2 + 2 * 3309 : s.publicKey.length === 2 + 2 * 32 && s.signature.length === 2 + 2 * 7856), {
    message: 'public key / signature length does not match the scheme',
  });

export function createApp(cfg: ApiConfig) {
  const chain = defineChain({
    id: cfg.chainId,
    name: `chain-${cfg.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  });
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl) });
  const relayer = cfg.relayerKey ? createWalletClient({ chain, transport: http(cfg.rpcUrl), account: privateKeyToAccount(cfg.relayerKey) }) : undefined;
  const spentPayments = new Set<string>();
  const inFlight = new Set<string>();
  const allow = new Set((cfg.vaultAllowlist ?? []).map((a) => getAddress(a)));
  const limit = cfg.rateLimitPerMin ?? 30;
  const hits = new Map<string, { n: number; reset: number }>();
  const clientOf = (c: Context) => {
    if (cfg.trustProxy) return c.req.header("x-real-ip") ?? "unknown";
    try {
      return getConnInfo(c).remote.address ?? 'unknown';
    } catch {
      return 'local';
    }
  };
  const rateLimited = (c: Context) => {
    const k = c.req.path + '|' + clientOf(c);
    const now = Date.now();
    const h = hits.get(k);
    if (!h || h.reset < now) {
      hits.set(k, { n: 1, reset: now + 60_000 });
      if (hits.size > 10_000) for (const [key, v] of hits) if (v.reset < now) hits.delete(key);
      return false;
    }
    return ++h.n > limit;
  };

  const app = new Hono();
  app.use('*', cors());
  app.use('*', bodyLimit({ maxSize: 96 * 1024, onError: (c) => c.json({ error: 'body too large' }, 413) }));
  for (const path of ['/relay', '/qaoa']) {
    app.use(path, async (c, next) => {
      if (rateLimited(c)) return c.json({ error: 'rate limited' }, 429);
      await next();
    });
  }

  app.get('/health', (c) => c.json({ ok: true, chainId: cfg.chainId, verifierMode: cfg.verifierMode }));

  // ---------------------------------------------------------------- PQ relayer
  app.post('/relay', async (c) => {
    const parsed = z
      .object({
        signed: signedSchema,
        vault: hex.optional(),
        // optional: the rest of the CLI output, so the relayer can also send the vault call
        submit: z.boolean().optional(),
        action: z.string().optional(),
        params: z.record(z.string(), z.unknown()).optional(),
        order: z.record(z.string(), z.unknown()).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid body', issues: parsed.error.issues }, 400);
    const s = parsed.data.signed as SignedDigest;

    if (!verifySignedDigest(s)) return c.json({ error: 'post-quantum signature does not verify' }, 422);
    const wantsTx = parsed.data.submit || cfg.verifierMode === 'mock';
    if (wantsTx) {
      if (!parsed.data.vault) return c.json({ error: 'vault is required' }, 400);
      if (!allow.has(getAddress(parsed.data.vault))) return c.json({ error: 'this relayer does not send transactions for that vault (VAULT_ALLOWLIST)' }, 403);
      if (inFlight.has(s.digest)) return c.json({ error: 'this signature is already being relayed' }, 409);
      inFlight.add(s.digest);
    }
    try {
      return await relayInner(c, parsed.data, s);
    } finally {
      if (wantsTx) inFlight.delete(s.digest);
    }
  });

  type RelayBody = { signed: unknown; vault?: string; submit?: boolean; action?: string; params?: Record<string, unknown>; order?: Record<string, unknown> };
  async function relayInner(c: Context, body: RelayBody, s: SignedDigest) {
    const parsed = { data: body };

    if (parsed.data.vault) {
      // the signing key must be one the vault actually trusts
      const vault = getAddress(parsed.data.vault);
      const [[m, sl, d], ms] = await Promise.all([
        Promise.all((['masterKey', 'recoveryKey', 'duressKey'] as const).map((fn) => pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: fn }))),
        pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'masterScheme' }),
      ]);
      const trusted = [...(s.scheme === ms ? [m, d] : []), ...(s.scheme === 1 ? [sl] : [])];
      if (!trusted.some((k) => k.toLowerCase() === s.keyCommitment.toLowerCase())) return c.json({ error: 'key is not registered on this vault' }, 422);
    }

    // submit mode: rebuild the action, check it matches the signed digest at the vault's current nonce
    let call: { functionName: string; args: unknown[] } | undefined;
    if (parsed.data.submit) {
      if (!parsed.data.vault) return c.json({ error: 'submit needs vault' }, 400);
      const vault = getAddress(parsed.data.vault);
      let p: ActionParams;
      let order: EvacuationOrder | undefined;
      try {
        if (parsed.data.order) {
          order = parseOrderJson(parsed.data.order);
          p = { action: 'ARM_EVACUATION', orderHash: evacuationOrderHash({ chainId: BigInt(cfg.chainId), vault }, order) };
        } else if (parsed.data.action) {
          p = parseActionJson(parsed.data.action, parsed.data.params ?? {});
        } else return c.json({ error: 'submit needs action+params or order (paste the full CLI output)' }, 400);
        call = toVaultCall(p, order);
      } catch (e) {
        return c.json({ error: 'bad action: ' + (e as Error).message.split('\n')[0] }, 400);
      }
      const [actionNonce, policyVersion] = await Promise.all([
        pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: nonceFunction(p.action) }),
        pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
      ]);
      const expected = actionDigest({ chainId: BigInt(cfg.chainId), vault, actionNonce, policyVersion: BigInt(policyVersion) }, p);
      if (expected.toLowerCase() !== s.digest.toLowerCase())
        return c.json({ error: 'signed digest does not match this action at the vault\'s current nonce/policy (re-sign with --nonce ' + actionNonce + ' --policy ' + policyVersion + ')' }, 409);
    }

    if (cfg.verifierMode === 'onchain') {
      // no attestation: the proof (publicKey || signature) goes straight into the vault call
      const proof = onchainProof(s);
      if (!call) return c.json({ verifiedOffChain: true, mode: 'onchain', proof });
      if (!relayer) return c.json({ error: 'relayer not configured (RELAYER_KEY)' }, 503);
      let vaultTx: Hex;
      try {
        vaultTx = await relayer.writeContract({
          address: getAddress(parsed.data.vault!),
          abi: noxiumVaultAbi,
          functionName: call.functionName,
          args: [...call.args, proof],
          account: relayer.account!,
          chain,
        } as never);
      } catch (e) {
        return c.json({ error: 'vault rejected the call: ' + ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).split('\n')[0] }, 422);
      }
      const rc = await pub.waitForTransactionReceipt({ hash: vaultTx });
      if (rc.status !== 'success') return c.json({ error: 'vault call reverted', vaultTx }, 502);
      return c.json({ verifiedOffChain: true, mode: 'onchain', submitted: call.functionName, vaultTx, gasUsed: rc.gasUsed.toString() });
    }
    if (cfg.verifierMode === 'zk') {
      return c.json({ error: 'zk proving is not wired yet (packages/zk-verifier)', verifiedOffChain: true }, 501);
    }
    if (!relayer || !cfg.mockVerifier) return c.json({ error: 'relayer not configured (RELAYER_KEY, MOCK_VERIFIER)' }, 503);
    const txHash = await relayer.writeContract({
      address: cfg.mockVerifier,
      abi: mockVerifierAbi,
      functionName: 'approve',
      args: [s.scheme, s.keyCommitment as Hex, s.digest as Hex],
      account: relayer.account!,
      chain,
    });
    await pub.waitForTransactionReceipt({ hash: txHash });
    if (!call) return c.json({ verifiedOffChain: true, attested: true, mode: 'mock', txHash });
    const vaultTx = await relayer.writeContract({
      address: getAddress(parsed.data.vault!),
      abi: noxiumVaultAbi,
      functionName: call.functionName,
      args: [...call.args, '0x'],
      account: relayer.account!,
      chain,
    } as never);
    const rc = await pub.waitForTransactionReceipt({ hash: vaultTx });
    if (rc.status !== 'success') return c.json({ error: 'vault call reverted', attestTx: txHash, vaultTx }, 502);
    return c.json({ verifiedOffChain: true, attested: true, mode: 'mock', txHash, submitted: call.functionName, vaultTx });
  }

  // ---------------------------------------------------------------- demo x402 resource
  app.get('/x402/feeds/rwa', async (c) => {
    if (!cfg.merchant || !cfg.usdg) return c.json({ error: 'demo merchant not configured (MERCHANT, USDG)' }, 503);
    const resource = '/x402/feeds/rwa';
    const header = c.req.header('x-payment');
    if (!header) {
      return c.json(
        {
          x402Version: 1,
          error: 'payment required',
          accepts: [
            {
              scheme: NOXIUM_SCHEME,
              network: `eip155:${cfg.chainId}`,
              maxAmountRequired: cfg.priceUsdg.toString(),
              payTo: cfg.merchant,
              asset: cfg.usdg,
              resource,
              description: 'Tokenized-equity signal feed (demo)',
              maxTimeoutSeconds: 120,
            },
          ],
        },
        402,
      );
    }

    let p: { payload: { txHash: Hex; vault: Address; chainId: number } };
    try {
      p = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    } catch {
      return c.json({ error: 'malformed X-PAYMENT' }, 400);
    }
    const txHash = p?.payload?.txHash;
    const vault = p?.payload?.vault;
    if (!b32.safeParse(txHash).success || !/^0x[0-9a-fA-F]{40}$/.test(String(vault))) return c.json({ error: 'malformed X-PAYMENT' }, 400);
    const key = txHash.toLowerCase();
    if (spentPayments.has(key)) return c.json({ error: 'payment already used' }, 409);
    spentPayments.add(key); // reserve before any await so one payment cannot be redeemed twice (audit L1)
    const refuse = (error: string, code: 402 | 400 = 402) => {
      spentPayments.delete(key);
      return c.json({ error }, code);
    };

    const receipt = await pub.getTransactionReceipt({ hash: txHash }).catch(() => null);
    if (!receipt || receipt.status !== 'success') return refuse('payment transaction not found or failed');

    const paid = receipt.logs.some((log) => {
      if (getAddress(log.address) !== getAddress(vault)) return false;
      try {
        const ev = decodeEventLog({ abi: noxiumVaultAbi, data: log.data, topics: log.topics });
        if (ev.eventName !== 'AgentPaid') return false;
        const a = ev.args as { to: Address; amount: bigint; memo: Hex };
        return getAddress(a.to) === getAddress(cfg.merchant!) && a.amount >= cfg.priceUsdg && a.memo === memoFor(resource);
      } catch {
        return false;
      }
    });
    if (!paid) return refuse('no matching AgentPaid event');

    // Real money must have moved: a Transfer emitted by the configured USDG contract itself,
    // from the paying vault to the merchant (a fake vault can emit AgentPaid, not this) (audit H3).
    const moved = receipt.logs.some((log) => {
      if (getAddress(log.address) !== getAddress(cfg.usdg!)) return false;
      try {
        const ev = decodeEventLog({ abi: erc20TransferAbi, data: log.data, topics: log.topics });
        return getAddress(ev.args.from) === getAddress(vault) && getAddress(ev.args.to) === getAddress(cfg.merchant!) && ev.args.value >= cfg.priceUsdg;
      } catch {
        return false;
      }
    });
    if (!moved) return refuse('no USDG transfer to the merchant in that transaction');

    c.header('x-payment-response', Buffer.from(JSON.stringify({ success: true, txHash })).toString('base64'));
    return c.json({
      feed: 'rwa-signals',
      generatedAt: new Date().toISOString(),
      note: 'Demo payload. Replace with a real data source.',
      paidWith: txHash,
    });
  });

  // ---------------------------------------------------------------- QAOA + QRNG solver
  app.post('/qaoa', async (c) => {
    const body = z
      .object({
        assets: z.array(z.object({ symbol: z.string().max(16), expectedReturn: z.number(), volatility: z.number().positive() })).min(2).max(10),
        budget: z.number().int().min(1),
        riskAversion: z.number().optional(),
        correlation: z.number().optional(),
        layers: z.number().int().min(1).max(4).optional(),
        slicing: z.object({ totalUsdg: z.number().positive(), chunks: z.number().int().min(1).max(64), windowMinutes: z.number().int().min(1) }).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid body', issues: body.error.issues }, 400);
    try {
      const r = runQaoa(body.data);
      let schedule;
      if (body.data.slicing) {
        const e = await entropy(body.data.slicing.chunks * 2, cfg.qrngUrl, fetch, cfg.qrngApiKey);
        schedule = {
          entropySource: e.source,
          perAsset: Object.entries(r.weights).map(([symbol, w]) => ({
            symbol,
            slices: sliceOrder(+(body.data.slicing!.totalUsdg * w).toFixed(6), body.data.slicing!.chunks, body.data.slicing!.windowMinutes, e.values),
          })),
        };
      }
      return c.json({ ...r, schedule });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  });

  // ---------------------------------------------------------------- exposure scan (used by the web scanner)
  app.get('/exposure/:address', async (c) => c.json(await scanExposure(c.req.param('address'), cfg.scanRpcs)));

  // ---------------------------------------------------------------- read-only vault status (used by /connect)
  const addr = (v: string) => (/^0x[0-9a-fA-F]{40}$/.test(v) ? getAddress(v) : null);
  const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
  const usd6 = (v: bigint) => (Number(v) / 1e6).toFixed(2);

  app.get('/vault/:address', async (c) => {
    const vault = addr(c.req.param('address'));
    if (!vault) return c.json({ error: 'not an address' }, 400);
    const code = await pub.getCode({ address: vault });
    if (!code || code === '0x') return c.json({ error: 'no contract at this address on chain ' + cfg.chainId }, 404);
    const r = <T>(functionName: string) => pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName } as never) as Promise<T>;
    const [policyVersion, actionNonce, recoveryNonce, masterScheme, lockedDown, lockdownEpoch, coldAddress, usdg, mldsa, slhdsa, duress, native] = await Promise.all([
      r<bigint>('policyVersion'),
      r<bigint>('actionNonce'),
      r<bigint>('recoveryNonce'),
      r<number>('masterScheme'),
      r<boolean>('lockedDown'),
      r<bigint>('lockdownEpoch'),
      r<Address>('coldAddress'),
      r<Address>('usdg'),
      r<Hex>('masterKey'),
      r<Hex>('recoveryKey'),
      r<Hex>('duressKey'),
      pub.getBalance({ address: vault }),
    ]).catch(() => {
      throw new Error('this contract does not look like a Noxium vault');
    });
    const usdgBalance = await pub.readContract({ address: usdg, abi: erc20, functionName: 'balanceOf', args: [vault] });
    return c.json({
      vault,
      chainId: cfg.chainId,
      policyVersion: String(policyVersion),
      actionNonce: String(actionNonce),
      recoveryNonce: String(recoveryNonce),
      masterScheme,
      lockedDown,
      lockdownEpoch: String(lockdownEpoch),
      coldAddress,
      usdg,
      usdgBalance: usd6(usdgBalance),
      nativeBalanceWei: String(native),
      keys: { master: mldsa, recovery: slhdsa, duress },
    });
  });

  app.get('/vault/:address/agent/:agent', async (c) => {
    const vault = addr(c.req.param('address'));
    const agent = addr(c.req.param('agent'));
    if (!vault || !agent) return c.json({ error: 'not an address' }, 400);
    const [a, remaining, isGuardian] = await Promise.all([
      pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'agents', args: [agent] }),
      pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'remainingAllowance', args: [agent] }),
      pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'guardians', args: [agent] }),
    ]);
    const [dailyCap, , , active, restrictRecipients, , , activeFrom] = a;
    const rem = remaining as bigint;
    // spending refills linearly at dailyCap per 24h; "spent" = what is still counted against the cap
    return c.json({ vault, agent, active, isGuardian, activeFrom: Number(activeFrom), dailyCapUsdg: usd6(dailyCap), spentTodayUsdg: usd6(dailyCap > rem ? dailyCap - rem : 0n), remainingUsdg: usd6(rem), restrictRecipients });
  });

  app.onError((err, c) => c.json({ error: err.message.split('\n')[0] }, 500));
  return app;
}
