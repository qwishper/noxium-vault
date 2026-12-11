// The air-gapped signer must refuse anything the online machine could use to trick it (audit H1).
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { commitments, deriveVaultKeys } from '../src/index.js';

const CLI = resolve(__dirname, '../dist/cli.js');
const MN = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const NEW = 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title';
const VAULT = '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0';
const CTX = ['--chain-id', '4663', '--vault', VAULT, '--nonce', '0', '--policy', '1'];

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('node', [CLI, ...args], { env: { ...process.env, NOXIUM_MNEMONIC: MN, NOXIUM_PASSPHRASE: '', ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('noxium-vault sign hardening', () => {
  it('refuses an "action" smuggled inside --params', () => {
    const r = run(['sign', '--action', 'REVOKE_AGENT', '--params', JSON.stringify({ action: 'WITHDRAW', agent: VAULT, token: VAULT, to: VAULT, amount: '1' }), ...CTX, '--yes']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/unexpected field "action"/);
  });

  it('refuses unknown or missing fields and non-boolean flags', () => {
    expect(run(['sign', '--action', 'REVOKE_AGENT', '--params', JSON.stringify({ agent: VAULT, extra: 1 }), ...CTX, '--yes']).err).toMatch(/unexpected field "extra"/);
    expect(run(['sign', '--action', 'WITHDRAW', '--params', JSON.stringify({ to: VAULT, amount: '1' }), ...CTX, '--yes']).err).toMatch(/missing "token"/);
    expect(run(['sign', '--action', 'SET_GUARDIAN', '--params', JSON.stringify({ guardian: VAULT, enabled: 'true' }), ...CTX, '--yes']).err).toMatch(/must be true or false/);
  });

  it('refuses to sign without a typed confirmation when not on a terminal', () => {
    const r = run(['sign', '--action', 'REVOKE_AGENT', '--params', JSON.stringify({ agent: VAULT }), ...CTX]);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/refusing to sign without confirmation/);
    expect(r.err).toMatch(/MAINNET \(4663\)/);
  });

  it('shows a high-risk warning for a withdrawal that is not to the cold address', () => {
    const r = run(['sign', '--action', 'WITHDRAW', '--params', JSON.stringify({ token: '0x0000000000000000000000000000000000000000', to: VAULT, amount: '1000000000000000000' }), '--cold', '0x00000000000000000000000000000000000c01d0', ...CTX, '--yes']);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/risk: HIGH/);
    expect(r.err).toMatch(/1 ETH/);
  });

  it('will not sign ARM_EVACUATION from an opaque hash', () => {
    expect(run(['sign', '--action', 'ARM_EVACUATION', '--params', '{"orderHash":"0x01"}', ...CTX, '--yes']).err).toMatch(/noxium-vault evac/);
  });

  it('ROTATE_KEYS derives the new keys offline and rejects hashes that do not match', () => {
    const want = commitments(deriveVaultKeys(NEW));
    const bad = run(['sign', '--action', 'ROTATE_KEYS', '--params', JSON.stringify({ coldAddress: VAULT, masterKey: '0x' + '11'.repeat(32) }), ...CTX, '--yes'], { NOXIUM_NEW_MNEMONIC: NEW });
    expect(bad.err).toMatch(/does not match/);
    expect(run(['sign', '--action', 'ROTATE_KEYS', '--params', JSON.stringify({ coldAddress: VAULT }), ...CTX, '--yes']).err).toMatch(/NOXIUM_NEW_MNEMONIC/);
    const ok = run(['sign', '--action', 'ROTATE_KEYS', '--params', JSON.stringify({ coldAddress: VAULT }), ...CTX, '--yes'], { NOXIUM_NEW_MNEMONIC: NEW });
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out).params.masterKey).toBe(want.masterKey);
  });

  it('requires --chain-id (no silent testnet default)', () => {
    expect(run(['sign', '--action', 'UNLOCK', '--vault', VAULT, '--nonce', '0', '--policy', '1', '--yes']).err).toMatch(/missing --chain-id/);
  });
});
