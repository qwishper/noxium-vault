import { createPublicClient, getAddress, http, isAddress } from 'viem';

export type AddressKind = 'evm' | 'btc-p2pkh' | 'btc-p2sh' | 'btc-p2wpkh' | 'btc-p2wsh' | 'btc-p2tr' | 'unknown';

export interface ExposureReport {
  address: string;
  kind: AddressKind;
  exposed: boolean | null;
  risk: 'exposed' | 'hidden' | 'contract' | 'unknown';
  reasons: string[];
  checks: { source: string; ok: boolean; detail: string }[];
  advice: string;
}

export function classify(addr: string): AddressKind {
  const a = addr.trim();
  if (isAddress(a, { strict: false })) return 'evm';
  if (/^bc1p[02-9ac-hj-np-z]{58}$/i.test(a)) return 'btc-p2tr';
  if (/^bc1q[02-9ac-hj-np-z]{38}$/i.test(a)) return 'btc-p2wpkh';
  if (/^bc1q[02-9ac-hj-np-z]{58}$/i.test(a)) return 'btc-p2wsh';
  if (/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) return 'btc-p2pkh';
  if (/^3[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) return 'btc-p2sh';
  return 'unknown';
}

type Fetch = typeof fetch;

export async function scanEvm(address: string, rpcs: { name: string; url: string }[]): Promise<ExposureReport> {
  const addr = getAddress(address);
  const checks: ExposureReport['checks'] = [];
  let exposed = false;
  let isContract = false;
  let anyOk = false;
  await Promise.all(
    rpcs.map(async ({ name, url }) => {
      try {
        const c = createPublicClient({ transport: http(url, { timeout: 8000 }) });
        const [nonce, code] = await Promise.all([c.getTransactionCount({ address: addr }), c.getCode({ address: addr })]);
        anyOk = true;
        if (code && code !== '0x') {
          isContract = true;
          checks.push({ source: name, ok: true, detail: 'contract account (no ECDSA key of its own)' });
        } else {
          if (nonce > 0) exposed = true;
          checks.push({ source: name, ok: true, detail: `nonce ${nonce}${nonce > 0 ? ' → public key published' : ''}` });
        }
      } catch (e) {
        checks.push({ source: name, ok: false, detail: `unreachable: ${(e as Error).message.split('\n')[0]}` });
      }
    }),
  );
  if (!anyOk) return { address: addr, kind: 'evm', exposed: null, risk: 'unknown', reasons: ['no RPC answered'], checks, advice: 'Retry later or set NOXIUM_SCAN_RPCS.' };
  if (isContract && !exposed)
    return { address: addr, kind: 'evm', exposed: false, risk: 'contract', reasons: ['address holds code'], checks, advice: 'Check the signer keys that control this contract instead.' };
  return {
    address: addr,
    kind: 'evm',
    exposed,
    risk: exposed ? 'exposed' : 'hidden',
    reasons: exposed
      ? ['This address has sent at least one transaction, so its secp256k1 public key is recoverable from the signature.']
      : ['No outgoing transaction found; only the hash of the public key is on-chain.'],
    checks,
    advice: exposed
      ? 'Move long-term holdings behind a post-quantum vault and stop reusing this address for storage.'
      : 'Keep it receive-only. The first outgoing transaction will reveal the key.',
  };
}

export async function scanBitcoin(address: string, f: Fetch = fetch, api = 'https://mempool.space/api'): Promise<ExposureReport> {
  const kind = classify(address);
  const checks: ExposureReport['checks'] = [];
  if (kind === 'btc-p2tr') {
    return {
      address,
      kind,
      exposed: true,
      risk: 'exposed',
      reasons: ['Taproot addresses encode the (tweaked) public key directly in the address.'],
      checks,
      advice: 'Funds on P2TR are quantum-exposed from the moment they are received.',
    };
  }
  try {
    const r = await f(`${api}/address/${address}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = (await r.json()) as { chain_stats: { spent_txo_count: number; funded_txo_count: number } };
    const spent = j.chain_stats.spent_txo_count;
    checks.push({ source: 'mempool.space', ok: true, detail: `${j.chain_stats.funded_txo_count} received, ${spent} spent outputs` });
    const exposed = spent > 0;
    return {
      address,
      kind,
      exposed,
      risk: exposed ? 'exposed' : 'hidden',
      reasons: exposed
        ? ['Outputs from this address were spent, so the public key (or script) is in the spending witness.']
        : ['Never spent from; only a hash is on-chain.'],
      checks,
      advice: exposed ? 'Any remaining balance here is quantum-exposed: sweep it to a fresh, never-spent address.' : 'Avoid address reuse after the first spend.',
    };
  } catch (e) {
    checks.push({ source: 'mempool.space', ok: false, detail: (e as Error).message });
    return { address, kind, exposed: null, risk: 'unknown', reasons: ['lookup failed'], checks, advice: 'Retry later.' };
  }
}

export async function scanExposure(address: string, rpcs: { name: string; url: string }[], f: Fetch = fetch): Promise<ExposureReport> {
  const kind = classify(address);
  if (kind === 'evm') return scanEvm(address, rpcs);
  if (kind === 'unknown')
    return { address, kind, exposed: null, risk: 'unknown', reasons: ['unrecognised address format'], checks: [], advice: 'Pass a 0x EVM address or a mainnet Bitcoin address.' };
  return scanBitcoin(address, f);
}
