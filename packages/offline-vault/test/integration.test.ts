import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAddress, keccak256, toBytes, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  ACTIONS,
  actionDigest,
  commitments,
  deriveVaultKeys,
  duressDigest,
  encodeParams,
  evacuationOrderHash,
  noxiumVaultAbi,
  nonceFunction,
  type ActionName,
  SCHEME,
  signDigest,
  verifySignedDigest,
  type ActionParams,
  type SignedDigest,
} from '../src/index.js';
import { ANVIL_KEYS, deploy, mockUsdgAbi, mockVerifierAbi, startAnvil } from './anvil.js';

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const COLD = getAddress('0x00000000000000000000000000000000000c01d0');
const AGENT = privateKeyToAccount(ANVIL_KEYS[1]);
const GUARDIAN = privateKeyToAccount(ANVIL_KEYS[2]);
const MERCHANT = getAddress('0x0000000000000000000000000000000000004402');

let env: Awaited<ReturnType<typeof startAnvil>>;
let vault: Address, verifier: Address, usdg: Address;
const keys = deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65);
const C = commitments(keys);

async function ctx(action: ActionName = 'ADD_AGENT') {
  const [actionNonce, policyVersion] = await Promise.all([
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: nonceFunction(action) }),
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
  ]);
  return { chainId: BigInt(await env.pub.getChainId()), vault, actionNonce, policyVersion: BigInt(policyVersion) };
}

/** Stand-in for the zk relayer: verify the real PQ signature off-chain, then attest on the mock verifier. */
async function relay(s: SignedDigest) {
  expect(verifySignedDigest(s)).toBe(true);
  const hash = await env.wallet(0).writeContract({ address: verifier, abi: mockVerifierAbi, functionName: 'approve', args: [s.scheme, s.keyCommitment, s.digest] });
  await env.pub.waitForTransactionReceipt({ hash });
}

async function send(i: number, functionName: string, args: unknown[]) {
  const hash = await env.wallet(i).writeContract({ address: vault, abi: noxiumVaultAbi, functionName, args } as never);
  return env.pub.waitForTransactionReceipt({ hash });
}

async function signAndRelay(p: ActionParams) {
  const scheme = p.action === 'ROTATE_KEYS' || p.action === 'UNLOCK' ? SCHEME.SLH_DSA_128S : SCHEME.ML_DSA_65;
  const s = signDigest(scheme, scheme === SCHEME.ML_DSA_65 ? keys.master : keys.recovery, actionDigest(await ctx(p.action), p));
  await relay(s);
}

beforeAll(async () => {
  env = await startAnvil(18545 + Math.floor(Math.random() * 1000));
  verifier = await deploy(env, 'MockPQVerifier.sol', 'MockPQVerifier');
  usdg = await deploy(env, 'MockUSDG.sol', 'MockUSDG');
  vault = await deploy(env, 'NoxiumVault.sol', 'NoxiumVault', [verifier, usdg, C.masterKey, C.recoveryKey, C.duressKey, COLD, 0]);
  const h = await env.wallet(0).writeContract({ address: usdg, abi: mockUsdgAbi, functionName: 'mint', args: [vault, 1_000_000_000n] });
  await env.pub.waitForTransactionReceipt({ hash: h });
}, 60_000);

afterAll(() => env?.stop());

describe('digest parity with NoxiumVault.sol', () => {
  const samples: ActionParams[] = [
    { action: 'ADD_AGENT', agent: AGENT.address, dailyCap: 10_000_000n, restrictRecipients: true, recipients: [MERCHANT, COLD] },
    { action: 'REVOKE_AGENT', agent: AGENT.address },
    { action: 'SET_GUARDIAN', guardian: GUARDIAN.address, enabled: true },
    { action: 'WITHDRAW', token: COLD, to: MERCHANT, amount: 123_456_789n },
    { action: 'ARM_EVACUATION', orderHash: keccak256(toBytes('order')) },
    { action: 'ROTATE_KEYS', masterKey: C.duressKey, recoveryKey: C.masterKey, duressKey: C.recoveryKey, coldAddress: MERCHANT },
    { action: 'UNLOCK' },
  ];
  for (const p of samples) {
    it(p.action, async () => {
      const onchain = await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'computeDigest', args: [ACTIONS[p.action], encodeParams(p)] });
      expect(actionDigest(await ctx(p.action), p)).toBe(onchain);
    });
  }

  it('evacuationOrderHash and duressDigest', async () => {
    const c = await ctx();
    const order = { coldAddress: COLD, tokens: [usdg], includeNative: true, policyVersion: c.policyVersion, salt: keccak256(toBytes('s')) };
    expect(evacuationOrderHash(c, order)).toBe(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'evacuationOrderHash', args: [order] }));
    expect(duressDigest({ ...c, lockdownEpoch: 0n })).toBe(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'duressDigest' }));
  });
});

describe('end-to-end: offline signatures drive the vault', () => {
  it('adds an MCP agent that pays within its cap and is blocked past it', async () => {
    await signAndRelay({ action: 'ADD_AGENT', agent: AGENT.address, dailyCap: 10_000_000n, restrictRecipients: true, recipients: [MERCHANT] });
    await send(0, 'addAgent', [AGENT.address, 10_000_000n, true, [MERCHANT], '0x']);
    await env.advance(86_400);
    await send(1, 'agentPay', [MERCHANT, 2_400_000n, keccak256(toBytes('x402'))]);
    expect(await env.pub.readContract({ address: usdg, abi: mockUsdgAbi, functionName: 'balanceOf', args: [MERCHANT] })).toBe(2_400_000n);
    await expect(send(1, 'agentPay', [MERCHANT, 8_000_000n, keccak256(toBytes('x'))])).rejects.toThrow(/CapExceeded/);
    await expect(send(1, 'agentPay', [COLD, 1n, keccak256(toBytes('x'))])).rejects.toThrow(/RecipientNotAllowed/);
  });

  it('a signature for one nonce cannot be replayed', async () => {
    const p: ActionParams = { action: 'SET_GUARDIAN', guardian: GUARDIAN.address, enabled: true };
    await signAndRelay(p);
    await send(0, 'setGuardian', [GUARDIAN.address, true, '0x']);
    await expect(send(0, 'setGuardian', [GUARDIAN.address, true, '0x'])).rejects.toThrow(/InvalidPQProof/);
  });

  it('guardian fires the armed evacuation to the cold address', async () => {
    const c = await ctx();
    const order = { coldAddress: COLD, tokens: [usdg], includeNative: false, policyVersion: c.policyVersion, salt: keccak256(toBytes('night')) };
    const orderHash = evacuationOrderHash(c, order);
    await signAndRelay({ action: 'ARM_EVACUATION', orderHash });
    await send(0, 'armEvacuation', [order, '0x']);
    await send(2, 'triggerEvacuation', [order]);
    expect(await env.pub.readContract({ address: usdg, abi: mockUsdgAbi, functionName: 'balanceOf', args: [COLD] })).toBe(1_000_000_000n - 2_400_000n);
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockedDown' })).toBe(true);
  });

  it('SLH-DSA recovery key unlocks; duress canary re-locks', async () => {
    await signAndRelay({ action: 'UNLOCK' });
    await send(0, 'unlock', ['0x']);
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockedDown' })).toBe(false);

    const c = await ctx();
    const epoch = await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockdownEpoch' });
    const canary = signDigest(SCHEME.ML_DSA_65, keys.duress, duressDigest({ ...c, lockdownEpoch: BigInt(epoch) }));
    await relay(canary);
    await send(2, 'duressLockdown', ['0x']);
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockedDown' })).toBe(true);
  }, 60_000);
});
