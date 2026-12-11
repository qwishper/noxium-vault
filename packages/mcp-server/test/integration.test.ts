import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createHttp, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { getAddress, keccak256, toBytes, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { actionDigest, commitments, deriveVaultKeys, evacuationOrderHash, noxiumVaultAbi, SCHEME, signDigest, type ActionParams } from '@noxium/vault';
import { ANVIL_KEYS, deploy, mockUsdgAbi, mockVerifierAbi, startAnvil } from '../../offline-vault/test/anvil.js';
import { loadConfig } from '../src/config.js';
import { createServer } from '../src/server.js';

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const COLD = getAddress('0x00000000000000000000000000000000000c01d0');
const MERCHANT = getAddress('0x0000000000000000000000000000000000004402');
const AGENT = privateKeyToAccount(ANVIL_KEYS[1]);

let env: Awaited<ReturnType<typeof startAnvil>>;
let http: Server;
let port = 0;
let vault: Address, verifier: Address, usdg: Address;
let client: Client;
const keys = deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65);
const C = commitments(keys);
const home = mkdtempSync(join(tmpdir(), 'noxium-mcp-'));

async function admin(p: ActionParams, fn: string, args: unknown[]) {
  const [nonce, policy] = await Promise.all([
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'actionNonce' }),
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
  ]);
  const s = signDigest(SCHEME.ML_DSA_65, keys.master, actionDigest({ chainId: 31337n, vault, actionNonce: nonce, policyVersion: BigInt(policy) }, p));
  await env.pub.waitForTransactionReceipt({ hash: await env.wallet(0).writeContract({ address: verifier, abi: mockVerifierAbi, functionName: 'approve', args: [s.scheme, s.keyCommitment, s.digest] }) });
  await env.pub.waitForTransactionReceipt({ hash: await env.wallet(0).writeContract({ address: vault, abi: noxiumVaultAbi, functionName: fn, args } as never) });
}

async function call(name: string, args: Record<string, unknown>) {
  const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
}

const balance = (a: Address) => env.pub.readContract({ address: usdg, abi: mockUsdgAbi, functionName: 'balanceOf', args: [a] });

beforeAll(async () => {
  env = await startAnvil(19545 + Math.floor(Math.random() * 1000));
  verifier = await deploy(env, 'MockPQVerifier.sol', 'MockPQVerifier');
  usdg = await deploy(env, 'MockUSDG.sol', 'MockUSDG');
  vault = await deploy(env, 'NoxiumVault.sol', 'NoxiumVault', [verifier, usdg, C.masterKey, C.recoveryKey, C.duressKey, COLD, 0]);
  await env.pub.waitForTransactionReceipt({ hash: await env.wallet(0).writeContract({ address: usdg, abi: mockUsdgAbi, functionName: 'mint', args: [vault, 50_000_000n] }) });

  await admin({ action: 'ADD_AGENT', agent: AGENT.address, dailyCap: 10_000_000n, restrictRecipients: true, recipients: [MERCHANT] }, 'addAgent', [AGENT.address, 10_000_000n, true, [MERCHANT], '0x']);
  await env.advance(86_400);
  await admin({ action: 'SET_GUARDIAN', guardian: AGENT.address, enabled: true }, 'setGuardian', [AGENT.address, true, '0x']);

  // evacuation order signed "offline", armed on-chain, written where the MCP server can find it
  const order = { coldAddress: COLD, tokens: [usdg], includeNative: false, policyVersion: 1n, salt: keccak256(toBytes('night')) };
  const orderHash = evacuationOrderHash({ chainId: 31337n, vault }, order);
  await admin({ action: 'ARM_EVACUATION', orderHash }, 'armEvacuation', [order, '0x']);
  const orderPath = join(home, 'evac.json');
  writeFileSync(orderPath, JSON.stringify({ order: { ...order, policyVersion: '1' }, orderHash }));

  // demo x402 merchant: 402 until it sees an X-PAYMENT header
  http = createHttp((req, res) => {
    if (!req.headers['x-payment']) {
      res.writeHead(402, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ x402Version: 1, accepts: [{ scheme: 'noxium-vault', network: 'eip155:31337', maxAmountRequired: '2400000', payTo: MERCHANT, asset: usdg, resource: '/feeds/rwa' }] }));
    }
    const p = JSON.parse(Buffer.from(String(req.headers['x-payment']), 'base64').toString());
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ feed: 'rwa-signals', paidWith: p.payload.txHash }));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()));
  port = (http.address() as { port: number }).port;

  const keyFile = join(home, 'session.key');
  writeFileSync(keyFile, ANVIL_KEYS[1]);
  const cfg = loadConfig({
    NOXIUM_RPC_URL: env.rpc,
    NOXIUM_CHAIN_ID: '31337',
    NOXIUM_VAULT: vault,
    NOXIUM_SESSION_KEY: keyFile,
    NOXIUM_HOME: home,
    NOXIUM_X402_ALLOW_PRIVATE: '1',
    NOXIUM_EVAC_ORDER: orderPath,
    NOXIUM_SCAN_RPCS: `anvil=${env.rpc}`,
    NOXIUM_QRNG_URL: '',
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(cfg).connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
}, 120_000);

afterAll(async () => {
  await client?.close();
  http?.close();
  env?.stop();
});

describe('noxium MCP server over a real MCP client', () => {
  it('lists the five tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['pq_encrypt_memory', 'pq_guardian_evacuate', 'pq_pay_x402', 'pq_qaoa_optimize', 'pq_scan_exposure']);
  });

  it('pq_pay_x402 dry run quotes without paying', async () => {
    const r = await call('pq_pay_x402', { url: `http://127.0.0.1:${port}/feeds/rwa`, maxAmountUsdg: 5, dryRun: true });
    expect(r.quote.priceUsdg).toBe('2.4');
    expect(await balance(MERCHANT)).toBe(0n);
  });

  it('pq_pay_x402 pays from the vault and unlocks the resource', async () => {
    const r = await call('pq_pay_x402', { url: `http://127.0.0.1:${port}/feeds/rwa`, maxAmountUsdg: 5 });
    expect(r.paid).toBe(true);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).paidWith).toBe(r.txHash);
    expect(await balance(MERCHANT)).toBe(2_400_000n);
  });

  it('pq_pay_x402 refuses when the price exceeds the caller limit', async () => {
    const r = await call('pq_pay_x402', { url: `http://127.0.0.1:${port}/feeds/rwa`, maxAmountUsdg: 1 });
    expect(r.paid).toBe(false);
    expect(r.reason).toMatch(/exceeds your limit/);
  });

  it('pq_scan_exposure sees the agent as exposed after it transacted', async () => {
    const r = await call('pq_scan_exposure', { address: AGENT.address });
    expect(r.exposed).toBe(true);
    const fresh = await call('pq_scan_exposure', { address: '0x000000000000000000000000000000000000dEaD' });
    expect(fresh.exposed).toBe(false);
  });

  it('pq_encrypt_memory round-trips', async () => {
    await call('pq_encrypt_memory', { action: 'write', name: 'strategy', text: 'rotate into TBILL if VIX > 30' });
    const r = await call('pq_encrypt_memory', { action: 'read', name: 'strategy' });
    expect(r.text).toBe('rotate into TBILL if VIX > 30');
  });

  it('pq_qaoa_optimize returns a plan with a slicing schedule', async () => {
    const r = await call('pq_qaoa_optimize', {
      assets: [
        { symbol: 'TSLA', expectedReturn: 0.14, volatility: 0.55 },
        { symbol: 'AMZN', expectedReturn: 0.11, volatility: 0.3 },
        { symbol: 'TBILL', expectedReturn: 0.045, volatility: 0.01 },
      ],
      budget: 2,
      slicing: { totalUsdg: 100, chunks: 4, windowMinutes: 60 },
    });
    expect(r.selection).toHaveLength(2);
    expect(r.execution).toMatch(/plan only/);
    expect(r.schedule.perAsset).toHaveLength(2);
  });

  it('pq_guardian_evacuate: status, refuses without cause, evacuates on a critical assessment', async () => {
    const s = await call('pq_guardian_evacuate', { action: 'status' });
    expect(s.isGuardian).toBe(true);
    expect(s.order.armed).toBe(true);

    const calm = await call('pq_guardian_evacuate', { action: 'evacuate', observations: { oracleDeviationPct: 3 } });
    expect(calm.done).toBe(false);

    const r = await call('pq_guardian_evacuate', { action: 'evacuate', observations: { oracleDeviationPct: 41, note: 'pool drained' } });
    expect(r.done).toBe(true);
    expect(await balance(COLD)).toBe(50_000_000n - 2_400_000n);

    const after = await call('pq_guardian_evacuate', { action: 'status' });
    expect(after.lockedDown).toBe(true);
  });

  it('after evacuation the agent can no longer pay', async () => {
    await expect(call('pq_pay_x402', { url: `http://127.0.0.1:${port}/feeds/rwa`, maxAmountUsdg: 5 })).resolves.toMatchObject({ paid: false });
  });
});
