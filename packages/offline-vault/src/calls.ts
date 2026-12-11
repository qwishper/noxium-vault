import { getAddress, type Address, type Hex } from 'viem';
import type { ActionParams, EvacuationOrder } from './digest.js';

/** Contract function + arguments (without the trailing `proof`) for a signed admin action. */
export function toVaultCall(p: ActionParams, order?: EvacuationOrder): { functionName: string; args: unknown[] } {
  switch (p.action) {
    case 'ADD_AGENT':
      return { functionName: 'addAgent', args: [p.agent, p.dailyCap, p.restrictRecipients, p.recipients] };
    case 'REVOKE_AGENT':
      return { functionName: 'revokeAgent', args: [p.agent] };
    case 'SET_GUARDIAN':
      return { functionName: 'setGuardian', args: [p.guardian, p.enabled] };
    case 'WITHDRAW':
      return { functionName: 'withdraw', args: [p.token, p.to, p.amount] };
    case 'CANCEL_WITHDRAWAL':
      return { functionName: 'cancelWithdrawal', args: [p.id] };
    case 'ARM_EVACUATION':
      if (!order) throw new Error('ARM_EVACUATION needs the full evacuation order, not only its hash');
      return { functionName: 'armEvacuation', args: [order] };
    case 'ROTATE_KEYS':
      return { functionName: 'rotateKeys', args: [p.masterKey, p.recoveryKey, p.duressKey, p.coldAddress] };
    case 'UNLOCK':
      return { functionName: 'unlock', args: [] };
  }
}

const BIG = new Set(['dailyCap', 'amount', 'policyVersion', 'id']);
const ADDR = ['agent', 'guardian', 'token', 'to', 'coldAddress'];

/** Rebuilds ActionParams from JSON (as printed by the CLI, where bigints are strings). */
export function parseActionJson(action: string, params: Record<string, unknown>): ActionParams {
  const p: Record<string, unknown> = { ...params, action };
  for (const k of Object.keys(p)) if (BIG.has(k) && p[k] !== undefined) p[k] = BigInt(p[k] as string);
  for (const k of ADDR) if (typeof p[k] === 'string') p[k] = getAddress(p[k] as string);
  if (Array.isArray(p.recipients)) p.recipients = (p.recipients as string[]).map((a) => getAddress(a));
  return p as unknown as ActionParams;
}

export function parseOrderJson(o: Record<string, unknown>): EvacuationOrder {
  return {
    coldAddress: getAddress(o.coldAddress as string),
    tokens: ((o.tokens as string[]) ?? []).map((t) => getAddress(t)),
    includeNative: !!o.includeNative,
    policyVersion: BigInt(o.policyVersion as string),
    salt: o.salt as Hex,
  };
}
