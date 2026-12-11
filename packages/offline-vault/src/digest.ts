import { encodeAbiParameters, keccak256, toBytes, type Address, type Hex } from 'viem';

/** Mirrors the constants and digests in NoxiumVault.sol byte-for-byte. */
export const DOMAIN_TAG = keccak256(toBytes('NoxiumVault.v1'));

export const ACTIONS = {
  ADD_AGENT: keccak256(toBytes('ADD_AGENT')),
  REVOKE_AGENT: keccak256(toBytes('REVOKE_AGENT')),
  SET_GUARDIAN: keccak256(toBytes('SET_GUARDIAN')),
  WITHDRAW: keccak256(toBytes('WITHDRAW')),
  CANCEL_WITHDRAWAL: keccak256(toBytes('CANCEL_WITHDRAWAL')),
  ARM_EVACUATION: keccak256(toBytes('ARM_EVACUATION')),
  ROTATE_KEYS: keccak256(toBytes('ROTATE_KEYS')),
  UNLOCK: keccak256(toBytes('UNLOCK')),
  DURESS_LOCKDOWN: keccak256(toBytes('DURESS_LOCKDOWN')),
} as const;

export type ActionName = Exclude<keyof typeof ACTIONS, 'DURESS_LOCKDOWN'>;

/** Which vault key must sign each action: the master key (scheme set per vault) or the SLH-DSA recovery key. */
export const ACTION_ROLE: Record<ActionName, 'master' | 'recovery'> = {
  ADD_AGENT: 'master',
  REVOKE_AGENT: 'master',
  SET_GUARDIAN: 'master',
  WITHDRAW: 'master',
  CANCEL_WITHDRAWAL: 'master',
  ARM_EVACUATION: 'master',
  ROTATE_KEYS: 'recovery',
  UNLOCK: 'recovery',
};

/** Recovery-key actions use the vault's separate recoveryNonce; all others use actionNonce. */
export function nonceFunction(action: ActionName): 'recoveryNonce' | 'actionNonce' {
  return ACTION_ROLE[action] === 'recovery' ? 'recoveryNonce' : 'actionNonce';
}

export interface VaultContext {
  chainId: bigint;
  vault: Address;
  actionNonce: bigint;
  policyVersion: bigint;
}

export type ActionParams =
  | { action: 'ADD_AGENT'; agent: Address; dailyCap: bigint; restrictRecipients: boolean; recipients: Address[] }
  | { action: 'REVOKE_AGENT'; agent: Address }
  | { action: 'SET_GUARDIAN'; guardian: Address; enabled: boolean }
  | { action: 'WITHDRAW'; token: Address; to: Address; amount: bigint }
  | { action: 'CANCEL_WITHDRAWAL'; id: bigint }
  | { action: 'ARM_EVACUATION'; orderHash: Hex }
  | { action: 'ROTATE_KEYS'; masterKey: Hex; recoveryKey: Hex; duressKey: Hex; coldAddress: Address }
  | { action: 'UNLOCK' };

/** ABI-encode an action's params exactly as the contract does. */
export function encodeParams(p: ActionParams): Hex {
  switch (p.action) {
    case 'ADD_AGENT':
      return encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint128' }, { type: 'bool' }, { type: 'address[]' }],
        [p.agent, p.dailyCap, p.restrictRecipients, p.recipients],
      );
    case 'REVOKE_AGENT':
      return encodeAbiParameters([{ type: 'address' }], [p.agent]);
    case 'SET_GUARDIAN':
      return encodeAbiParameters([{ type: 'address' }, { type: 'bool' }], [p.guardian, p.enabled]);
    case 'WITHDRAW':
      return encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [p.token, p.to, p.amount]);
    case 'CANCEL_WITHDRAWAL':
      return encodeAbiParameters([{ type: 'uint256' }], [p.id]);
    case 'ARM_EVACUATION':
      return encodeAbiParameters([{ type: 'bytes32' }], [p.orderHash]);
    case 'ROTATE_KEYS':
      return encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'address' }],
        [p.masterKey, p.recoveryKey, p.duressKey, p.coldAddress],
      );
    case 'UNLOCK':
      return '0x';
  }
}

/** NoxiumVault.computeDigest(actionType, params) */
export function computeDigest(ctx: VaultContext, actionType: Hex, params: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'bytes32' },
        { type: 'uint256' },
        { type: 'address' },
        { type: 'bytes32' },
        { type: 'uint256' },
        { type: 'uint64' },
        { type: 'bytes32' },
      ],
      [DOMAIN_TAG, ctx.chainId, ctx.vault, actionType, ctx.actionNonce, ctx.policyVersion, keccak256(params)],
    ),
  );
}

export function actionDigest(ctx: VaultContext, p: ActionParams): Hex {
  return computeDigest(ctx, ACTIONS[p.action], encodeParams(p));
}

/** NoxiumVault.duressDigest() — nonce-independent, so it can be pre-signed. */
export function duressDigest(ctx: { chainId: bigint; vault: Address; lockdownEpoch: bigint; policyVersion: bigint }): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }, { type: 'uint64' }, { type: 'uint64' }],
      [DOMAIN_TAG, ctx.chainId, ctx.vault, ACTIONS.DURESS_LOCKDOWN, ctx.lockdownEpoch, ctx.policyVersion],
    ),
  );
}

export interface EvacuationOrder {
  coldAddress: Address;
  tokens: Address[];
  includeNative: boolean;
  policyVersion: bigint;
  salt: Hex;
}

/** NoxiumVault.evacuationOrderHash(order) */
export function evacuationOrderHash(ctx: { chainId: bigint; vault: Address }, o: EvacuationOrder): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'bytes32' },
        { type: 'uint256' },
        { type: 'address' },
        { type: 'address' },
        { type: 'address[]' },
        { type: 'bool' },
        { type: 'uint64' },
        { type: 'bytes32' },
      ],
      [DOMAIN_TAG, ctx.chainId, ctx.vault, o.coldAddress, o.tokens, o.includeNative, o.policyVersion, o.salt],
    ),
  );
}
