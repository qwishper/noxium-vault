import { decodeFunctionData, formatUnits, maxUint256, type Address, type Hex } from 'viem';
import { erc20Abi, noxiumVaultAbi } from './abi.js';

export type Risk = 'low' | 'medium' | 'high';

export interface DecodedCall {
  contract: 'NoxiumVault' | 'ERC20' | 'unknown';
  functionName: string;
  args: Record<string, unknown>;
  warnings: string[];
  risk: Risk;
}

export interface DecodeContext {
  /** The user's cold address; payments elsewhere are flagged. */
  coldAddress?: Address;
  /** Token decimals for human-readable amounts (default 6, USDG). */
  decimals?: number;
  /** Daily cap above which an agent grant is flagged (base units). Default 1,000 USDG. */
  capWarnAbove?: bigint;
}

const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function named(abiItem: { inputs?: readonly { name?: string }[] } | undefined, args: readonly unknown[] | undefined) {
  const out: Record<string, unknown> = {};
  (abiItem?.inputs ?? []).forEach((inp, i) => {
    out[inp.name || `arg${i}`] = args?.[i];
  });
  return out;
}

function bump(cur: Risk, next: Risk): Risk {
  const order: Risk[] = ['low', 'medium', 'high'];
  return order.indexOf(next) > order.indexOf(cur) ? next : cur;
}

/**
 * Offline anti-phishing decoder: turns raw calldata into plain words and flags
 * anything that would move funds somewhere other than the cold address.
 */
export function decodeCalldata(data: Hex, ctx: DecodeContext = {}): DecodedCall {
  const dec = ctx.decimals ?? 6;
  const capWarn = ctx.capWarnAbove ?? 1_000n * 10n ** BigInt(dec);
  const warnings: string[] = [];
  let risk: Risk = 'low';

  for (const [contract, abi] of [['NoxiumVault', noxiumVaultAbi], ['ERC20', erc20Abi]] as const) {
    let decoded;
    try {
      decoded = decodeFunctionData({ abi, data });
    } catch {
      continue;
    }
    const item = (abi as readonly { type: string; name?: string; inputs?: readonly { name?: string }[] }[]).find(
      (x) => x.type === 'function' && x.name === decoded.functionName,
    );
    const args = named(item, decoded.args as readonly unknown[] | undefined);
    const fn = decoded.functionName;

    if (fn === 'withdraw') {
      const to = args.to as Address;
      const isEth = BigInt(args.token as string) === 0n;
      const amount = isEth ? `${formatUnits(args.amount as bigint, 18)} ETH` : `${formatUnits(args.amount as bigint, dec)} of token ${args.token as string}`;
      if (!same(to, ctx.coldAddress)) {
        warnings.push(`Sends ${amount} to ${to}, which is NOT your cold address. It waits 24 hours in the vault's queue; lock the vault before then if you did not mean this.`);
        risk = bump(risk, ctx.coldAddress ? 'high' : 'medium');
      } else {
        warnings.push(`Sends ${amount} to your cold address.`);
      }
    }
    if (fn === 'setGuardian') {
      if (args.enabled) {
        warnings.push(`Makes ${args.guardian as string} a guardian: it can lock the vault and fire armed evacuations.`);
        risk = bump(risk, 'medium');
      } else {
        warnings.push(`Removes guardian ${args.guardian as string}.`);
      }
    }
    if (fn === 'cancelWithdrawal') warnings.push(`Cancels queued withdrawal #${String(args.id)}. Moves no funds.`);
    if (fn === 'setGuardian' && !args.enabled) warnings.push('Guardian removal takes effect 24 hours after this is sent.');
    if (fn === 'revokeAgent') warnings.push(`Revokes agent ${args.agent as string}.`);
    if (fn === 'addAgent') {
      if ((args.dailyCap as bigint) > capWarn) {
        warnings.push(`Agent daily cap is ${formatUnits(args.dailyCap as bigint, dec)}, above your warning threshold.`);
        risk = bump(risk, 'medium');
      }
      warnings.push(`Agent ${args.agent as string} may spend ${formatUnits(args.dailyCap as bigint, dec)} per 24h, starting 24 hours after this is sent (an existing agent pauses for 24h).`);
      if (!args.restrictRecipients) {
        warnings.push('Agent may pay ANY recipient (no allowlist).');
        risk = bump(risk, 'medium');
      } else {
        warnings.push(`Allowed recipients: ${(args.recipients as string[]).join(', ') || '(none)'}`);
      }
    }
    if (fn === 'rotateKeys') {
      warnings.push('Replaces every vault key and revokes all agents and guardians. Whoever holds the new keys owns the vault.');
      risk = bump(risk, 'high');
      if (ctx.coldAddress && !same(args.newColdAddress as string, ctx.coldAddress)) {
        warnings.push(`Changes the cold address to ${args.newColdAddress as string}.`);
        risk = bump(risk, 'high');
      }
    }
    if (fn === 'armEvacuation' || fn === 'triggerEvacuation') {
      const order = args.order as { coldAddress: Address } | undefined;
      if (order && ctx.coldAddress && !same(order.coldAddress, ctx.coldAddress)) {
        warnings.push(`Evacuation target ${order.coldAddress} is NOT your cold address.`);
        risk = bump(risk, 'high');
      }
    }
    if (fn === 'approve' || fn === 'increaseAllowance') {
      const amount = (args.amount ?? args.addedValue) as bigint;
      if (amount === maxUint256) {
        warnings.push(`UNLIMITED token approval to ${args.spender as string}.`);
        risk = bump(risk, 'high');
      } else {
        warnings.push(`Allows ${args.spender as string} to spend ${formatUnits(amount, dec)}.`);
        risk = bump(risk, 'medium');
      }
    }
    if ((fn === 'transfer' || fn === 'transferFrom') && !same(args.to as string, ctx.coldAddress)) {
      warnings.push(`Transfers ${formatUnits(args.amount as bigint, dec)} to ${args.to as string}.`);
      risk = bump(risk, 'medium');
    }
    return { contract, functionName: fn, args, warnings, risk };
  }

  return {
    contract: 'unknown',
    functionName: data.slice(0, 10),
    args: {},
    warnings: ['Unknown function selector. Never sign calldata you cannot read.'],
    risk: 'high',
  };
}
