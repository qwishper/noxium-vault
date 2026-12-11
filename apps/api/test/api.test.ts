import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAddress, keccak256, parseAbi, toBytes, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { actionDigest, commitments, deriveVaultKeys, evacuationOrderHash, noxiumVaultAbi, SCHEME, signAction, signDigest } from '@noxium/vault';
import { memoFor, paymentHeader } from '@noxium/mcp/x402';
import { ANVIL_KEYS, deploy, mockUsdgAbi, startAnvil } from '../../../packages/offline-vault/test/anvil.js';
import { createApp } from '../src/app.js';

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const COLD = getAddress('0x00000000000000000000000000000000000c01d0');
const MERCHANT = getAddress('0x0000000000000000000000000000000000004402');
const AGENT = privateKeyToAccount(ANVIL_KEYS[1]);
const keys = deriveVaultKeys(MNEMONIC, '', SCHEME.ML_DSA_65);
const C = commitments(keys);

let env: Awaited<ReturnType<typeof startAnvil>>;
let vault: Address, verifier: Address, usdg: Address;
let app: ReturnType<typeof createApp>;

const post = (path: string, body: unknown) => app.request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

async function ctx() {
  const [n, p] = await Promise.all([
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'actionNonce' }),
    env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
  ]);
  return { chainId: 31337n, vault, actionNonce: n, policyVersion: BigInt(p) };
}

async function agentPay(memo: `0x${string}`, amount = 2_400_000n) {
  const hash = await env.wallet(1).writeContract({ address: vault, abi: noxiumVaultAbi, functionName: 'agentPay', args: [MERCHANT, amount, memo] });
  await env.pub.waitForTransactionReceipt({ hash });
  return hash;
}

beforeAll(async () => {
  env = await startAnvil(20545 + Math.floor(Math.random() * 1000));
  verifier = await deploy(env, 'MockPQVerifier.sol', 'MockPQVerifier');
  usdg = await deploy(env, 'MockUSDG.sol', 'MockUSDG');
  vault = await deploy(env, 'NoxiumVault.sol', 'NoxiumVault', [verifier, usdg, C.masterKey, C.recoveryKey, C.duressKey, COLD, 0]);
  await env.pub.waitForTransactionReceipt({ hash: await env.wallet(0).writeContract({ address: usdg, abi: mockUsdgAbi, functionName: 'mint', args: [vault, 50_000_000n] }) });
  app = createApp({
    rpcUrl: env.rpc,
    chainId: 31337,
    relayerKey: ANVIL_KEYS[0],
    verifierMode: 'mock',
    mockVerifier: verifier,
    vaultAllowlist: [vault],
    rateLimitPerMin: 1000,
    merchant: MERCHANT,
    usdg,
    priceUsdg: 2_400_000n,
    scanRpcs: [{ name: 'anvil', url: env.rpc }],
  });
}, 60_000);

afterAll(() => env?.stop());

describe('relayer', () => {
  it('verifies a real ML-DSA signature, attests it, and the vault accepts the action', async () => {
    const p = { action: 'ADD_AGENT' as const, agent: AGENT.address, dailyCap: 10_000_000n, restrictRecipients: true, recipients: [MERCHANT] };
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, actionDigest(await ctx(), p));
    const r = await post('/relay', { signed, vault });
    expect(r.status).toBe(200);
    expect((await r.json()).attested).toBe(true);
    const hash = await env.wallet(0).writeContract({ address: vault, abi: noxiumVaultAbi, functionName: 'addAgent', args: [AGENT.address, 10_000_000n, true, [MERCHANT], '0x'] });
    expect((await env.pub.waitForTransactionReceipt({ hash })).status).toBe('success');
    await env.advance(86_400); // agents can pay 24h after being added
  });

  it('rejects a tampered signature', async () => {
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, keccak256(toBytes('a')));
    const r = await post('/relay', { signed: { ...signed, digest: keccak256(toBytes('b')) } });
    expect(r.status).toBe(422);
  });

  it('rejects a valid signature from a key the vault does not trust', async () => {
    const stranger = deriveVaultKeys(MNEMONIC, 'decoy', SCHEME.ML_DSA_65);
    const signed = signDigest(SCHEME.ML_DSA_65, stranger.master, keccak256(toBytes('x')));
    const r = await post('/relay', { signed, vault });
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatch(/not registered/);
  });
});

describe('x402 demo resource', () => {
  const resource = '/x402/feeds/rwa';

  it('answers 402 with a USDG quote', async () => {
    const r = await app.request(resource);
    expect(r.status).toBe(402);
    const j = await r.json();
    expect(j.accepts[0].maxAmountRequired).toBe('2400000');
  });

  it('serves the resource after a verified on-chain agentPay, once', async () => {
    const txHash = await agentPay(memoFor(resource));
    const h = paymentHeader({ network: 'eip155:31337', txHash, vault, agent: AGENT.address, chainId: 31337 });
    const r = await app.request(resource, { headers: { 'x-payment': h } });
    expect(r.status).toBe(200);
    expect((await r.json()).paidWith).toBe(txHash);
    const replay = await app.request(resource, { headers: { 'x-payment': h } });
    expect(replay.status).toBe(409);
  });

  it('rejects a payment for a different resource (memo mismatch)', async () => {
    const txHash = await agentPay(memoFor('/something-else'));
    const h = paymentHeader({ network: 'eip155:31337', txHash, vault, agent: AGENT.address, chainId: 31337 });
    expect((await app.request(resource, { headers: { 'x-payment': h } })).status).toBe(402);
  });
});

describe('solver + scanner', () => {
  it('POST /qaoa returns a selection', async () => {
    const r = await post('/qaoa', {
      assets: [
        { symbol: 'TSLA', expectedReturn: 0.14, volatility: 0.55 },
        { symbol: 'TBILL', expectedReturn: 0.045, volatility: 0.01 },
        { symbol: 'GOLD', expectedReturn: 0.06, volatility: 0.15 },
      ],
      budget: 2,
    });
    expect(r.status).toBe(200);
    expect((await r.json()).selection).toHaveLength(2);
  });

  it('GET /exposure reports the agent as exposed', async () => {
    const r = await app.request(`/exposure/${AGENT.address}`);
    expect((await r.json()).exposed).toBe(true);
  });
});

describe('vault status', () => {
  it('GET /vault/:address reads the live vault', async () => {
    const r = await app.request('/vault/' + vault);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.coldAddress).toBe(COLD);
    expect(j.usdg).toBe(getAddress(usdg));
    expect(j.keys.master).toBe(C.masterKey);
    expect(j.lockedDown).toBe(false);
    expect(Number(j.usdgBalance)).toBeGreaterThan(0);
  });

  it('GET /vault/:address/agent/:agent shows the cap and what is left today', async () => {
    const j = await (await app.request('/vault/' + vault + '/agent/' + AGENT.address)).json();
    expect(j.active).toBe(true);
    expect(j.dailyCapUsdg).toBe('10.00');
    expect(Number(j.remainingUsdg)).toBeLessThanOrEqual(10);
  });

  it('rejects junk and non-contracts', async () => {
    expect((await app.request('/vault/hello')).status).toBe(400);
    expect((await app.request('/vault/' + COLD)).status).toBe(404);
  });
});

describe('relayer submit mode', () => {
  const GUARD = getAddress('0x000000000000000000000000000000000000beef');

  it('attests and sends the vault call from the pasted CLI output', async () => {
    const params = { guardian: GUARD, enabled: true };
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, actionDigest(await ctx(), { action: 'SET_GUARDIAN', ...params }));
    const r = await post('/relay', { vault, submit: true, action: 'SET_GUARDIAN', params, signed });
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.submitted).toBe('setGuardian');
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'guardians', args: [GUARD] })).toBe(true);
  });

  it('arms an evacuation order from `noxium-vault evac` output', async () => {
    const order = { coldAddress: COLD, tokens: [usdg], includeNative: true, policyVersion: '1', salt: keccak256(toBytes('relay-arm')) };
    const o = { ...order, policyVersion: 1n };
    const orderHash = evacuationOrderHash({ chainId: 31337n, vault }, o);
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, actionDigest(await ctx(), { action: 'ARM_EVACUATION', orderHash }));
    const r = await post('/relay', { vault, submit: true, order, orderHash, signed });
    expect(r.status).toBe(200);
    expect((await r.json()).submitted).toBe('armEvacuation');
    expect(await env.pub.readContract({ address: vault, abi: noxiumVaultAbi, functionName: 'armedEvacuations', args: [orderHash] })).toBe(true);
  });

  it('refuses a signature made for an old nonce, before spending gas', async () => {
    const stale = { ...(await ctx()), actionNonce: 0n };
    const params = { guardian: GUARD, enabled: false };
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, actionDigest(stale, { action: 'SET_GUARDIAN', ...params }));
    const r = await post('/relay', { vault, submit: true, action: 'SET_GUARDIAN', params, signed });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/re-sign with --nonce/);
  });
});

describe('relayer in onchain mode (SlhDsaPQVerifier, no attestation)', () => {
  const slhKeys = deriveVaultKeys(MNEMONIC); // default SLH-DSA profile
  const S = commitments(slhKeys);
  let v2: Address;
  let onchain: ReturnType<typeof createApp>;
  const post2 = (body: unknown) => onchain.request('/relay', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

  beforeAll(async () => {
    const slhVerifier = await deploy(env, 'SlhDsaPQVerifier.sol', 'SlhDsaPQVerifier');
    v2 = await deploy(env, 'NoxiumVault.sol', 'NoxiumVault', [slhVerifier, usdg, S.masterKey, S.recoveryKey, S.duressKey, COLD, 1]);
    onchain = createApp({ rpcUrl: env.rpc, chainId: 31337, relayerKey: ANVIL_KEYS[0], verifierMode: 'onchain', priceUsdg: 1n, scanRpcs: [], vaultAllowlist: [v2] });
  }, 60_000);

  async function ctx2() {
    const [n, p] = await Promise.all([
      env.pub.readContract({ address: v2, abi: noxiumVaultAbi, functionName: 'actionNonce' }),
      env.pub.readContract({ address: v2, abi: noxiumVaultAbi, functionName: 'policyVersion' }),
    ]);
    return { chainId: 31337n, vault: v2, actionNonce: n, policyVersion: BigInt(p) };
  }

  it('sends the vault call with publicKey||signature as proof', async () => {
    const params = { agent: AGENT.address, dailyCap: '5000000', restrictRecipients: false, recipients: [] as string[] };
    const p = { action: 'ADD_AGENT' as const, agent: AGENT.address, dailyCap: 5_000_000n, restrictRecipients: false, recipients: [] };
    const signed = signAction(slhKeys, 'ADD_AGENT', actionDigest(await ctx2(), p));
    const r = await post2({ vault: v2, submit: true, action: 'ADD_AGENT', params, signed });
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.mode).toBe('onchain');
    expect(j.submitted).toBe('addAgent');
    const a = await env.pub.readContract({ address: v2, abi: noxiumVaultAbi, functionName: 'agents', args: [AGENT.address] });
    expect(a[0]).toBe(5_000_000n);
  });

  it('refuses an ML-DSA key on an SLH-DSA vault before sending anything', async () => {
    const p = { action: 'SET_GUARDIAN' as const, guardian: AGENT.address, enabled: true };
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, actionDigest(await ctx2(), p));
    const r = await post2({ vault: v2, submit: true, action: 'SET_GUARDIAN', params: { guardian: AGENT.address, enabled: true }, signed });
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatch(/not registered/);
  });

  it('without submit, returns the proof bytes for the caller to send', async () => {
    const p = { action: 'SET_GUARDIAN' as const, guardian: AGENT.address, enabled: true };
    const signed = signAction(slhKeys, 'SET_GUARDIAN', actionDigest(await ctx2(), p));
    const j = await (await post2({ vault: v2, signed })).json();
    expect(j.proof.length).toBe(2 + 2 * (32 + 7856));
  });
});

describe('audit fixes (relayer abuse, fake payments, oversized input)', () => {
  it('H2: will not spend gas on a vault outside VAULT_ALLOWLIST', async () => {
    const other = await deploy(env, 'NoxiumVault.sol', 'NoxiumVault', [verifier, usdg, C.masterKey, C.recoveryKey, C.duressKey, COLD, 0]);
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, keccak256(toBytes('h2')));
    const r = await post('/relay', { signed, vault: other });
    expect(r.status).toBe(403);
  });

  it('H2: mock attestation needs a vault', async () => {
    const signed = signDigest(SCHEME.ML_DSA_65, keys.master, keccak256(toBytes('h2b')));
    expect((await post('/relay', { signed })).status).toBe(400);
  });

  it('H3: a contract that only emits AgentPaid gets nothing', async () => {
    const fake = await deploy(env, 'AuditFixes.t.sol', 'FakePayer', [usdg]);
    const hash = await env.wallet(1).writeContract({
      address: fake,
      abi: parseAbi(['function pay(address to, uint256 amount, bytes32 memo)']),
      functionName: 'pay',
      args: [MERCHANT, 10_000_000n, memoFor('/x402/feeds/rwa')],
    });
    await env.pub.waitForTransactionReceipt({ hash });
    const h = paymentHeader({ network: 'eip155:31337', txHash: hash, vault: fake, agent: AGENT.address, chainId: 31337 });
    const r = await app.request('/x402/feeds/rwa', { headers: { 'x-payment': h } });
    expect(r.status).toBe(402);
    expect((await r.json()).error).toMatch(/no USDG transfer/);
  });

  it('M1: oversized bodies and wrong-length keys are refused before any crypto', async () => {
    const big = await post('/relay', { signed: { v: 1, scheme: 1, keyCommitment: '0x' + '0'.repeat(64), digest: '0x' + '0'.repeat(64), publicKey: '0x' + 'ab'.repeat(200_000), signature: '0x' } });
    expect(big.status).toBe(413);
    const wrong = await post('/relay', { signed: { v: 1, scheme: 1, keyCommitment: '0x' + '0'.repeat(64), digest: '0x' + '0'.repeat(64), publicKey: '0x' + 'ab'.repeat(33), signature: '0x' + 'cd'.repeat(7856) } });
    expect(wrong.status).toBe(400);
  });

  it('M1: /qaoa refuses more than 10 assets', async () => {
    const assets = Array.from({ length: 11 }, (_, i) => ({ symbol: 'A' + i, expectedReturn: 0.1, volatility: 0.2 }));
    expect((await post('/qaoa', { assets, budget: 3 })).status).toBe(400);
  });
});
