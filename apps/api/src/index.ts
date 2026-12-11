import { serve } from '@hono/node-server';
import { getAddress, type Hex } from 'viem';
import { createApp } from './app.js';

const env = process.env;
const rpcUrl = env.RPC_URL ?? 'https://rpc.testnet.chain.robinhood.com';
const MODES = ['onchain', 'mock', 'zk'] as const;
const verifierMode = (env.VERIFIER_MODE ?? 'onchain') as (typeof MODES)[number];
if (!MODES.includes(verifierMode)) throw new Error(`VERIFIER_MODE must be one of ${MODES.join(', ')}`);
const chainId = Number(env.CHAIN_ID ?? 46630);
if (verifierMode === 'mock' && chainId === 4663) throw new Error('mock verifier mode is testnet only; use VERIFIER_MODE=onchain on mainnet');
const app = createApp({
  rpcUrl,
  chainId,
  relayerKey: env.RELAYER_KEY as Hex | undefined,
  verifierMode,
  vaultAllowlist: (env.VAULT_ALLOWLIST ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((a) => getAddress(a)),
  trustProxy: env.TRUST_PROXY === '1',
  rateLimitPerMin: env.RATE_LIMIT_PER_MIN ? Number(env.RATE_LIMIT_PER_MIN) : undefined,
  mockVerifier: env.MOCK_VERIFIER ? getAddress(env.MOCK_VERIFIER) : undefined,
  merchant: env.MERCHANT ? getAddress(env.MERCHANT) : undefined,
  usdg: env.USDG ? getAddress(env.USDG) : undefined,
  priceUsdg: BigInt(env.PRICE_USDG_BASE_UNITS ?? 2_400_000),
  qrngUrl: env.QRNG_URL ?? (env.QRNG_API_KEY ? 'https://api.quantumnumbers.anu.edu.au' : 'https://qrng.anu.edu.au/API/jsonI.php'),
  qrngApiKey: env.QRNG_API_KEY || undefined,
  scanRpcs: (env.SCAN_RPCS ?? `robinhood-testnet=${rpcUrl},ethereum=https://ethereum-rpc.publicnode.com`).split(',').map((p) => {
    const i = p.indexOf('=');
    return { name: p.slice(0, i), url: p.slice(i + 1) };
  }),
});

const port = Number(env.PORT ?? 3101);
serve({ fetch: app.fetch, port }, () => console.log(`noxium api listening on http://localhost:${port}`));
