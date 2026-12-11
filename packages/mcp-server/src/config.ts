import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createWalletClient, defineChain, getAddress, http, type Address, type Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';

export interface Config {
  rpcUrl: string;
  chainId: number;
  vault?: Address;
  sessionKey?: Hex;
  dailyCapUsdg?: number;
  home: string;
  /** let pq_pay_x402 fetch localhost/private URLs (local development only) */
  allowPrivateUrls: boolean;
  evacOrderPath?: string;
  scanRpcs: { name: string; url: string }[];
  qrngUrl?: string;
  qrngApiKey?: string;
}

function readKey(v?: string): Hex | undefined {
  if (!v) return undefined;
  const raw = /^0x[0-9a-fA-F]{64}$/.test(v.trim()) ? v.trim() : existsSync(v) ? readFileSync(v, 'utf8').trim() : '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) throw new Error('NOXIUM_SESSION_KEY must be a path to a file holding a 0x-prefixed 32-byte hex key');
  return raw as Hex;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const chainId = Number(env.NOXIUM_CHAIN_ID ?? 4663);
  const rpcUrl = env.NOXIUM_RPC_URL ?? (chainId === 46630 ? 'https://rpc.testnet.chain.robinhood.com' : 'https://rpc.mainnet.chain.robinhood.com');
  const scanRpcs = (env.NOXIUM_SCAN_RPCS ?? `robinhood-testnet=${rpcUrl},ethereum=https://ethereum-rpc.publicnode.com`)
    .split(',')
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('=');
      return { name: p.slice(0, i), url: p.slice(i + 1) };
    });
  return {
    rpcUrl,
    chainId,
    vault: env.NOXIUM_VAULT && /^0x[0-9a-fA-F]{40}$/.test(env.NOXIUM_VAULT) ? getAddress(env.NOXIUM_VAULT) : undefined,
    sessionKey: readKey(env.NOXIUM_SESSION_KEY),
    dailyCapUsdg: env.NOXIUM_DAILY_CAP_USDG ? Number(env.NOXIUM_DAILY_CAP_USDG) : undefined,
    home: env.NOXIUM_HOME ?? join(homedir(), '.noxium'),
    allowPrivateUrls: env.NOXIUM_X402_ALLOW_PRIVATE === '1',
    evacOrderPath: env.NOXIUM_EVAC_ORDER,
    scanRpcs,
    qrngUrl: env.NOXIUM_QRNG_URL ?? (env.NOXIUM_QRNG_API_KEY ? 'https://api.quantumnumbers.anu.edu.au' : 'https://qrng.anu.edu.au/API/jsonI.php'),
    qrngApiKey: env.NOXIUM_QRNG_API_KEY || undefined,
  };
}

export function chainOf(cfg: Config) {
  return defineChain({
    id: cfg.chainId,
    name: cfg.chainId === 4663 ? 'Robinhood Chain' : `Robinhood Chain (${cfg.chainId})`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  });
}

export function clients(cfg: Config) {
  const chain = chainOf(cfg);
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl) });
  let account: PrivateKeyAccount | undefined;
  let wallet: ReturnType<typeof createWalletClient> | undefined;
  if (cfg.sessionKey) {
    account = privateKeyToAccount(cfg.sessionKey);
    wallet = createWalletClient({ chain, transport: http(cfg.rpcUrl), account });
  }
  return { chain, pub, wallet, account };
}

export function requireVault(cfg: Config): Address {
  if (!cfg.vault) throw new Error('NOXIUM_VAULT is not set');
  return cfg.vault;
}
