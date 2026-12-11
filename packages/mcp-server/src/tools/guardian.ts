import { readFileSync } from 'node:fs';
import { getAddress, type Address, type Hex } from 'viem';

export interface Observations {
  oracleDeviationPct?: number;
  tvlDropPct?: number;
  protocolPaused?: boolean;
  unexpectedOutflowUsd?: number;
  note?: string;
}

export interface Thresholds {
  oracleDeviationPct: number;
  tvlDropPct: number;
  unexpectedOutflowUsd: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { oracleDeviationPct: 25, tvlDropPct: 30, unexpectedOutflowUsd: 1_000_000 };

export interface Assessment {
  evacuate: boolean;
  severity: 'none' | 'watch' | 'critical';
  triggers: string[];
}

/** Deterministic rules: the LLM gathers observations, these rules decide. */
export function assess(o: Observations, t: Thresholds = DEFAULT_THRESHOLDS): Assessment {
  const triggers: string[] = [];
  const watch: string[] = [];
  const check = (v: number | undefined, lim: number, label: string) => {
    if (v === undefined) return;
    if (v >= lim) triggers.push(`${label} ${v} ≥ ${lim}`);
    else if (v >= lim / 2) watch.push(`${label} ${v} (half of ${lim})`);
  };
  check(o.oracleDeviationPct, t.oracleDeviationPct, 'oracle deviation %');
  check(o.tvlDropPct, t.tvlDropPct, 'TVL drop %');
  check(o.unexpectedOutflowUsd, t.unexpectedOutflowUsd, 'unexpected outflow USD');
  if (o.protocolPaused) triggers.push('protocol paused by its admins');
  if (triggers.length) return { evacuate: true, severity: 'critical', triggers };
  return { evacuate: false, severity: watch.length ? 'watch' : 'none', triggers: watch };
}

export interface StoredOrder {
  order: { coldAddress: Address; tokens: Address[]; includeNative: boolean; policyVersion: bigint; salt: Hex };
  orderHash: Hex;
}

/** Reads the JSON emitted by `noxium-vault evac`. */
export function loadOrder(path: string): StoredOrder {
  const j = JSON.parse(readFileSync(path, 'utf8'));
  const o = j.order;
  return {
    orderHash: j.orderHash,
    order: {
      coldAddress: getAddress(o.coldAddress),
      tokens: o.tokens.map((t: string) => getAddress(t)),
      includeNative: !!o.includeNative,
      policyVersion: BigInt(o.policyVersion),
      salt: o.salt,
    },
  };
}
