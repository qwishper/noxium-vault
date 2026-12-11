// End-to-end with the REAL on-chain verifier: SLH-DSA keys from the CLI, SlhDsaPQVerifier on anvil,
// no relayer attestation. proof = publicKey || signature.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { getAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  actionDigest,
  commitments,
  deriveVaultKeys,
  duressDigest,
  noxiumVaultAbi,
  nonceFunction,
  type ActionName,
  onchainProof,
  parseActionJson,
  parseOrderJson,
  SCHEME,
  signAction,
  signDuress,
  toVaultCall,
  type ActionParams,
  type SignedDigest,
} from '../src/index.js';
import { ANVIL_KEYS, deploy, mockUsdgAbi, startAnvil } from './anvil.js';

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const CLI = resolve(__dirname, '../dist/cli.js');
const COLD = getAddress('0x00000000000000000000000000000000000c01d0');
const AGENT = privateKeyToAccount(ANVIL_KEYS[1]);
const GUARDIAN = privateKeyToAccount(ANVIL_KEYS[2]);

let env: Awaited<ReturnType<typeof startAnvil>>;
let vault: Address, verifier: Address, usdg: Address, chainId: bigint;
const keys = deriveVaultKeys(MNEMONIC); // default profile: SLH-DSA master
const C = commitments(keys);

async function ctx(action: ActionName = 'ADD_AGENT') {
  const [actionNonce, policyVersion] = await Promise.all([
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: nonceFunction(action) }),
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
  ]);
  return { chainId, vault, actionNonce, policyVersion: BigInt(policyVersion) };
}

function cli(args: string[], passphrase = ''): Record<string, unknown> {
  const out = execFileSync('node', [CLI, ...args, '--yes'], { env: { ...process.env, NOXIUM_MNEMONIC: MNEMONIC, NOXIUM_PASSPHRASE: passphrase }, stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out.toString());
}

async function send(i: number, functionName: string, args: unknown[]) {
  const hash = await env.wallet(i).writeContract({ address: vault, abi: noxiumVaultAbi, functionName, args } as never);
  return env.pub.waitForTransactionReceipt({ hash });
}

async function sendAction(p: ActionParams, signed: SignedDigest) {
  const call = toVaultCall(p);
  return send(0, call.functionName, [...call.args, onchainProof(signed)]);
}

async function reverts(fn: () => Promise<unknown>, name: string) {
  await expect(fn()).rejects.toThrow(name);
}

beforeAll(async () => {
  env = await startAnvil(19545 + Math.floor(Math.random() * 1000));
  chainId = BigInt(await env.pub.getChainId());
  verifier = await deploy(env, 'SlhDsaPQVerifier.sol', 'SlhDsaPQVerifier');
  usdg = await deploy(env, 'MockUSDG.sol', 'MockUSDG');
  vault = await deploy(env, 'NoxiumVault.sol', 'NoxiumVault', [verifier, usdg, C.masterKey, C.recoveryKey, C.duressKey, COLD, SCHEME.SLH_DSA_128S]);
  const h = await env.wallet(0).writeContract({ address: usdg, abi: mockUsdgAbi, functionName: 'mint', args: [vault, 500_000_000n] });
  await env.pub.waitForTransactionReceipt({ hash: h });
}, 60_000);

afterAll(() => env?.stop());

describe('on-chain SLH-DSA verification (no relayer trust)', () => {
  it('CLI defaults to the SLH-DSA profile and its commitments match the vault', async () => {
    const k = cli(['keys']);
    expect(k.masterScheme).toBe(1);
    expect(k.masterKey).toBe(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'masterKey' }));
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'masterScheme' })).toBe(1);
  });

  it('adds an agent from raw `noxium-vault sign` output', async () => {
    const c = await ctx();
    const params = { agent: AGENT.address, dailyCap: '25000000', restrictRecipients: false, recipients: [] };
    const out = cli(['sign', '--action', 'ADD_AGENT', '--params', JSON.stringify(params), '--chain-id', String(chainId), '--vault', vault, '--nonce', String(c.actionNonce), '--policy', String(c.policyVersion)]);
    const signed = out.signed as SignedDigest;
    expect(signed.scheme).toBe(1);
    const p = parseActionJson('ADD_AGENT', out.params as Record<string, unknown>);
    const rc = await sendAction(p, signed);
    expect(rc.status).toBe('success');
    console.log(`addAgent gas with on-chain SLH-DSA check: ${rc.gasUsed}`);
    const a = await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'agents', args: [AGENT.address] });
    expect(a[0]).toBe(25_000_000n);
  });

  it('rejects a tampered signature', async () => {
    const p: ActionParams = { action: 'SET_GUARDIAN', guardian: GUARDIAN.address, enabled: true };
    const s = signAction(keys, p.action, actionDigest(await ctx(p.action), p));
    const bad = { ...s, signature: (s.signature.slice(0, 200) + (s.signature[200] === '0' ? '1' : '0') + s.signature.slice(201)) as Hex };
    await reverts(() => sendAction(p, bad), 'InvalidPQProof');
  });

  it('rejects the decoy vault keys (25th word)', async () => {
    const decoy = deriveVaultKeys(MNEMONIC, 'blue-umbrella');
    const p: ActionParams = { action: 'SET_GUARDIAN', guardian: GUARDIAN.address, enabled: true };
    const s = signAction(decoy, p.action, actionDigest(await ctx(p.action), p));
    await reverts(() => sendAction(p, s), 'InvalidPQProof');
  });

  it('rejects the recovery key for a master action', async () => {
    const p: ActionParams = { action: 'SET_GUARDIAN', guardian: GUARDIAN.address, enabled: true };
    const { signDigest } = await import('../src/index.js');
    const s = signDigest(SCHEME.SLH_DSA_128S, keys.recovery, actionDigest(await ctx(p.action), p));
    await reverts(() => sendAction(p, s), 'InvalidPQProof');
  });

  it('queues a withdrawal to a non-cold address for 24h and cancels it with CANCEL_WITHDRAWAL', async () => {
    const signAndSend = async (action: ActionName, params: Record<string, unknown>) => {
      const c = await ctx(action);
      const out = cli(['sign', '--action', action, '--params', JSON.stringify(params), '--chain-id', String(chainId), '--vault', vault, '--nonce', String(c.actionNonce), '--policy', String(c.policyVersion)]);
      return sendAction(parseActionJson(action, out.params as Record<string, unknown>), out.signed as SignedDigest);
    };
    const id = await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'nextWithdrawalId' });
    expect((await signAndSend('WITHDRAW', { token: usdg, to: AGENT.address, amount: '1000000' })).status).toBe('success');
    const queued = await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'pendingWithdrawals', args: [id] });
    expect(queued[2]).toBe(AGENT.address);
    expect((await signAndSend('CANCEL_WITHDRAWAL', { id: String(id) })).status).toBe('success');
    const gone = await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'pendingWithdrawals', args: [id] });
    expect(gone[1]).toBe(0n);
  });

  it('sets a guardian, arms an evacuation from `noxium-vault evac`, and a replayed proof fails', async () => {
    const p: ActionParams = { action: 'SET_GUARDIAN', guardian: GUARDIAN.address, enabled: true };
    const s = signAction(keys, p.action, actionDigest(await ctx(p.action), p));
    expect((await sendAction(p, s)).status).toBe('success');
    await reverts(() => sendAction(p, s), 'InvalidPQProof'); // nonce moved on

    const c = await ctx();
    const out = cli(['evac', '--cold', COLD, '--tokens', usdg, '--native', '--chain-id', String(chainId), '--vault', vault, '--nonce', String(c.actionNonce), '--policy', String(c.policyVersion)]);
    const order = parseOrderJson(out.order as Record<string, unknown>);
    const call = toVaultCall({ action: 'ARM_EVACUATION', orderHash: out.orderHash as Hex }, order);
    expect((await send(0, call.functionName, [...call.args, onchainProof(out.signed as SignedDigest)])).status).toBe('success');

    const before = await env.pub.readContract({ address: usdg, abi: mockUsdgAbi, functionName: 'balanceOf', args: [COLD] });
    expect((await send(2, 'triggerEvacuation', [order])).status).toBe('success');
    const after = await env.pub.readContract({ address: usdg, abi: mockUsdgAbi, functionName: 'balanceOf', args: [COLD] });
    expect(after - before).toBe(500_000_000n);
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockedDown' })).toBe(true);
  });

  it('unlocks with the SLH-DSA recovery key, then the duress canary locks again', async () => {
    const p: ActionParams = { action: 'UNLOCK' };
    expect((await sendAction(p, signAction(keys, 'UNLOCK', actionDigest(await ctx(p.action), p)))).status).toBe('success');
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockedDown' })).toBe(false);

    const [epoch, policy] = await Promise.all([
      env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockdownEpoch' }),
      env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
    ]);
    const canary = signDuress(keys, duressDigest({ chainId, vault, lockdownEpoch: BigInt(epoch), policyVersion: BigInt(policy) }));
    expect((await send(1, 'duressLockdown', [onchainProof(canary)])).status).toBe('success');
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'lockedDown' })).toBe(true);
  });

  it('rotates keys with the recovery key; old master stops working', async () => {
    const next = commitments(deriveVaultKeys(MNEMONIC, 'rotated'));
    const p: ActionParams = { action: 'ROTATE_KEYS', masterKey: next.masterKey, recoveryKey: next.recoveryKey, duressKey: next.duressKey, coldAddress: COLD } as ActionParams;
    expect((await sendAction(p, signAction(keys, 'ROTATE_KEYS', actionDigest(await ctx(p.action), p)))).status).toBe('success');
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'masterKey' })).toBe(next.masterKey);
    const u: ActionParams = { action: 'UNLOCK' };
    const stale = signAction(keys, 'UNLOCK', actionDigest(await ctx(u.action), u)); // correct digest, retired key
    await reverts(() => sendAction(u, stale), 'InvalidPQProof');
  });
});
