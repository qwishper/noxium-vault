#!/usr/bin/env node
// Stylus deployment helper without cargo-stylus.
//   node scripts/stylus.mjs initcode [out.hex]          write the contract-creation bytecode
//   node scripts/stylus.mjs probe --rpc URL             simulate activation + verify() on a live chain
//                                                       (eth_call with state overrides: free, no key)
//   node scripts/stylus.mjs fee --rpc URL --program A   data fee to activate a deployed program
// Deploy with your own keystore:
//   cast send --account deployer --rpc-url $RPC --create $(cat initcode.hex)
//   cast send --account deployer --rpc-url $RPC 0x0000000000000000000000000000000000000071 \
//     "activateProgram(address)" <program> --value <fee from `fee`>
import { readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { concat, createPublicClient, decodeFunctionResult, encodeFunctionData, http, keccak256, parseAbi, parseEther, toHex, numberToHex, formatEther } from 'viem';

const here = dirname(fileURLToPath(import.meta.url));
const WASM = resolve(here, '../target/wasm32-unknown-unknown/release/noxium_stylus_verifier.wasm');
const VECTORS = resolve(here, '../../zk-verifier/core/tests/vectors.json');
const PROBE = resolve(here, '../../contracts/out/StylusProbe.sol/StylusProbe.json');
const ARBWASM = '0x0000000000000000000000000000000000000071';
const verifierAbi = parseAbi(['function verify(uint8 scheme, bytes32 keyCommitment, bytes32 digest, bytes proof) view returns (bool)']);
const arbWasmAbi = parseAbi(['function activateProgram(address program) payable returns (uint16 version, uint256 dataFee)', 'function codehashVersion(bytes32) view returns (uint16)']);

/** Deployed code: EFF000 magic + 0x00 (no dictionary) + brotli(wasm). */
export function programCode(wasm = readFileSync(WASM)) {
  const c = brotliCompressSync(wasm, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22 } });
  return concat(['0xeff00000', toHex(c)]);
}

/** Creation code that returns `code`: PUSH32 len DUP1 PUSH1 43 PUSH1 0 CODECOPY PUSH1 0 RETURN 00 <code> */
export function initCode(code) {
  const len = (code.length - 2) / 2;
  return concat(['0x7f', numberToHex(len, { size: 32 }), '0x80602b60003960' + '00f3' + '00', code]);
}

export function verifyCalls() {
  const v = JSON.parse(readFileSync(VECTORS, 'utf8'));
  const out = [];
  for (const k of ['mldsa', 'slhdsa']) {
    const x = v[k];
    const proof = concat([x.publicKey, x.signature]);
    out.push({ name: `${k} valid`, expect: true, data: encodeFunctionData({ abi: verifierAbi, functionName: 'verify', args: [x.scheme, x.keyCommitment, x.digest, proof] }) });
    const bad = toHex(BigInt(x.digest) ^ 1n, { size: 32 });
    out.push({ name: `${k} other digest`, expect: false, data: encodeFunctionData({ abi: verifierAbi, functionName: 'verify', args: [x.scheme, x.keyCommitment, bad, proof] }) });
  }
  return out;
}

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const cmd = args[0];

if (cmd === 'initcode') {
  const code = programCode();
  const init = initCode(code);
  const out = args[1] && !args[1].startsWith('--') ? args[1] : 'initcode.hex';
  writeFileSync(out, init);
  console.log(JSON.stringify({ out, initCodeBytes: (init.length - 2) / 2, programCodeHash: keccak256(code) }, null, 2));
} else if (cmd === 'probe') {
  const rpc = flag('rpc');
  if (!rpc) throw new Error('--rpc required');
  const client = createPublicClient({ transport: http(rpc) });
  const probe = JSON.parse(readFileSync(PROBE, 'utf8'));
  const PROG = '0x00000000000000000000000000000000000c0de1';
  const PROBE_AT = '0x00000000000000000000000000000000000c0de2';
  const FROM = '0x00000000000000000000000000000000000c0de3';
  const code = programCode();
  console.log(JSON.stringify({ chainId: await client.getChainId(), programBytes: (code.length - 2) / 2 }));
  let failed = 0;
  for (const c of verifyCalls()) {
    const data = encodeFunctionData({ abi: probe.abi, functionName: 'run', args: [PROG, c.data] });
    const raw = await client.request({
      method: 'eth_call',
      params: [
        { from: FROM, to: PROBE_AT, data, value: numberToHex(parseEther('0.05')), gas: numberToHex(30_000_000) },
        'latest',
        { [PROG]: { code }, [PROBE_AT]: { code: probe.deployedBytecode.object }, [FROM]: { balance: numberToHex(parseEther('1')) } },
      ],
    });
    const [version, dataFee, gasUsed, ok, ret] = decodeFunctionResult({ abi: probe.abi, functionName: 'run', data: raw });
    const got = ok && ret.length === 66 ? BigInt(ret) === 1n : null;
    const pass = got === c.expect;
    if (!pass) failed++;
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${c.name}: returned ${got} | stylus v${version} | activation fee ${formatEther(dataFee)} ETH | verify gas ${gasUsed}`);
  }
  process.exit(failed ? 1 : 0);
} else if (cmd === 'fee') {
  const rpc = flag('rpc'), program = flag('program');
  const client = createPublicClient({ transport: http(rpc) });
  const { result } = await client.simulateContract({ address: ARBWASM, abi: arbWasmAbi, functionName: 'activateProgram', args: [program], value: parseEther('0.05'), account: flag('from') ?? program });
  console.log(JSON.stringify({ version: result[0], dataFeeWei: result[1].toString(), suggestedValueWei: ((result[1] * 12n) / 10n).toString(), dataFeeEth: formatEther(result[1]) }));
} else {
  console.log('usage: stylus.mjs initcode [out.hex] | probe --rpc URL | fee --rpc URL --program ADDR [--from ADDR]');
  process.exit(1);
}
