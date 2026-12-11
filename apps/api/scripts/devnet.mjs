#!/usr/bin/env node
// Local devnet: anvil + a Noxium vault checked by the real on-chain SLH-DSA verifier (mock USDG) + the API relayer.
//   pnpm --filter @noxium/api devnet     (ANVIL_PORT=8545 PORT=3102)
// Uses anvil's public dev keys and a public test mnemonic. Never use these anywhere real.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { commitments, deriveVaultKeys } from '@noxium/vault';
import { createApp } from '../dist/app.js';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, '../../../packages/contracts/out');
const ANVIL_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
export const DEV_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const anvilPort = Number(process.env.ANVIL_PORT ?? 8545);
const apiPort = Number(process.env.PORT ?? 3102);
const rpc = `http://127.0.0.1:${anvilPort}`;

const anvil = spawn('anvil', ['--port', String(anvilPort), '--silent'], { stdio: 'ignore' });
const stop = () => {
  anvil.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('uncaughtException', (e) => {
  console.error(e);
  anvil.kill();
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  console.error(e);
  anvil.kill();
  process.exit(1);
});

const pub = createPublicClient({ chain: foundry, transport: http(rpc) });
const wallet = createWalletClient({ chain: foundry, transport: http(rpc), account: privateKeyToAccount(ANVIL_KEY) });
for (let i = 0; i < 100; i++) {
  try {
    await pub.getChainId();
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 100));
  }
}

const art = (file, name) => {
  const j = JSON.parse(readFileSync(resolve(OUT, file, `${name}.json`), 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object };
};
const deploy = async (file, name, args = []) => {
  const { abi, bytecode } = art(file, name);
  const r = await pub.waitForTransactionReceipt({ hash: await wallet.deployContract({ abi, bytecode, args }) });
  return r.contractAddress;
};

const C = commitments(deriveVaultKeys(DEV_MNEMONIC));
const COLD = '0x00000000000000000000000000000000000c01d0';
const verifier = await deploy('SlhDsaPQVerifier.sol', 'SlhDsaPQVerifier');
const usdg = await deploy('MockUSDG.sol', 'MockUSDG');
const vault = await deploy('NoxiumVault.sol', 'NoxiumVault', [verifier, usdg, C.masterKey, C.recoveryKey, C.duressKey, COLD, 1]);
await pub.waitForTransactionReceipt({
  hash: await wallet.writeContract({ address: usdg, abi: parseAbi(['function mint(address,uint256)']), functionName: 'mint', args: [vault, 100_000_000n] }),
});

const app = createApp({
  rpcUrl: rpc,
  chainId: 31337,
  relayerKey: ANVIL_KEY,
  verifierMode: 'onchain',
  vaultAllowlist: [vault],
  usdg,
  priceUsdg: 2_400_000n,
  scanRpcs: [{ name: 'devnet', url: rpc }],
});
serve({ fetch: app.fetch, port: apiPort }, () => {
  console.log(JSON.stringify({ rpc, api: `http://localhost:${apiPort}`, chainId: 31337, vault, usdg, verifier, cold: COLD, mnemonic: DEV_MNEMONIC }, null, 2));
});
