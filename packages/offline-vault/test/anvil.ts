import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi, type Abi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

const OUT = resolve(__dirname, '../../contracts/out');
export const ANVIL_KEYS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
] as const satisfies readonly Hex[];

export function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(resolve(OUT, file, `${name}.json`), 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

export const mockVerifierAbi = parseAbi(['function approve(uint8 scheme, bytes32 keyCommitment, bytes32 digest)']);
export const mockUsdgAbi = parseAbi(['function mint(address to, uint256 amount)', 'function balanceOf(address) view returns (uint256)']);

export async function startAnvil(port: number) {
  const proc: ChildProcess = spawn('anvil', ['--port', String(port), '--silent'], { stdio: 'ignore' });
  const rpc = `http://127.0.0.1:${port}`;
  const pub = createPublicClient({ chain: foundry, transport: http(rpc) });
  for (let i = 0; i < 100; i++) {
    try {
      await pub.getChainId();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const wallet = (i: number) => createWalletClient({ chain: foundry, transport: http(rpc), account: privateKeyToAccount(ANVIL_KEYS[i]) });
  /** move chain time forward (agents and withdrawals wait 24h) */
  const advance = async (seconds: number) => {
    for (const [method, params] of [['evm_increaseTime', [seconds]], ['evm_mine', []]] as const)
      await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  };
  return { proc, rpc, pub, wallet, advance, stop: () => proc.kill() };
}

export async function deploy(env: Awaited<ReturnType<typeof startAnvil>>, file: string, name: string, args: unknown[] = []) {
  const { abi, bytecode } = artifact(file, name);
  const hash = await env.wallet(0).deployContract({ abi, bytecode, args });
  const r = await env.pub.waitForTransactionReceipt({ hash });
  return r.contractAddress!;
}
