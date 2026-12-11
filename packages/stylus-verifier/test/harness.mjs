// Runs the compiled Stylus WASM in Node with a mock vm_hooks host and checks
// (1) Stylus activation rules we can check offline, (2) verify() on real signatures.
import { readFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(here, '../target/wasm32-unknown-unknown/release/noxium_stylus_verifier.wasm');
const vectors = JSON.parse(readFileSync(resolve(here, '../../zk-verifier/core/tests/vectors.json'), 'utf8'));
const bytes = readFileSync(wasmPath);
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed++;
};

// ---- static checks ----
const compressed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22 } });
check('compressed size under 24 KiB Stylus limit', compressed.length <= 24576, `${bytes.length} B raw → ${compressed.length} B brotli`);
const mod = new WebAssembly.Module(bytes);
const imports = WebAssembly.Module.imports(mod);
const allowed = new Set(['read_args', 'write_result', 'pay_for_memory_grow']);
check('imports only vm_hooks host functions', imports.every((i) => i.module === 'vm_hooks' && allowed.has(i.name)), imports.map((i) => `${i.module}.${i.name}`).join(','));
check('imports pay_for_memory_grow', imports.some((i) => i.name === 'pay_for_memory_grow'));
const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
check('exports user_entrypoint + memory', exports.includes('user_entrypoint') && exports.includes('memory'), exports.join(','));

// float opcode scan over the code section (Stylus rejects floating point)
function scanFloats(b) {
  let p = 8;
  const u = () => { let r = 0, s = 0, x; do { x = b[p++]; r |= (x & 0x7f) << s; s += 7; } while (x & 0x80); return r >>> 0; };
  const sk = () => { let x; do { x = b[p++]; } while (x & 0x80); };
  const FLOAT = new Set([0x2a, 0x2b, 0x38, 0x39, 0x43, 0x44]);
  for (let o = 0x5b; o <= 0x66; o++) FLOAT.add(o);
  for (let o = 0x8b; o <= 0xa6; o++) FLOAT.add(o);
  for (const o of [0xa8, 0xa9, 0xaa, 0xab, 0xae, 0xaf, 0xb0, 0xb1]) FLOAT.add(o);
  for (let o = 0xb2; o <= 0xbf; o++) FLOAT.add(o);
  const VT = new Set([0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f]);
  let floats = 0, funcs = 0, maxPages = 0;
  while (p < b.length) {
    const id = b[p++], size = u(), end = p + size;
    if (id === 5) { u(); const flag = u(); maxPages = u(); if (flag & 1) u(); }
    if (id === 10) {
      const n = u();
      for (let f = 0; f < n; f++) {
        funcs++;
        const bsz = u(), bend = p + bsz;
        const nl = u();
        for (let i = 0; i < nl; i++) { u(); const t = b[p++]; if (t === 0x7d || t === 0x7c) floats++; }
        while (p < bend) {
          const op = b[p++];
          if (FLOAT.has(op)) floats++;
          if (op === 0x43) { p += 4; continue; }
          if (op === 0x44) { p += 8; continue; }
          if (op >= 0x02 && op <= 0x04) { if (b[p] === 0x40 || VT.has(b[p])) p++; else sk(); }
          else if (op === 0x0c || op === 0x0d || op === 0x10 || (op >= 0x20 && op <= 0x26) || op === 0xd2) u();
          else if (op === 0x0e) { const k = u(); for (let i = 0; i <= k; i++) u(); }
          else if (op === 0x11) { u(); u(); }
          else if (op === 0x1c) { const k = u(); p += k; }
          else if (op >= 0x28 && op <= 0x3e) { u(); u(); }
          else if (op === 0x3f || op === 0x40) p++;
          else if (op === 0x41 || op === 0x42) sk();
          else if (op === 0xd0) p++;
          else if (op === 0xfc) {
            const s = u();
            if (s <= 7) floats++;
            else if (s === 8) { u(); p++; } else if (s === 9 || s === 13 || (s >= 15 && s <= 17)) u();
            else if (s === 10) p += 2; else if (s === 11) p++; else if (s === 12 || s === 14) { u(); u(); }
          } else if (op === 0xfd || op === 0xfe) throw new Error(`unsupported prefix 0x${op.toString(16)}`);
        }
        p = bend;
      }
    }
    p = end;
  }
  return { floats, funcs, maxPages };
}
const scan = scanFloats(bytes);
check('no floating point instructions', scan.floats === 0, `${scan.funcs} functions scanned, floats=${scan.floats}`);
check('initial memory is small', scan.maxPages <= 8, `${scan.maxPages} pages (64 KiB each)`);

// ---- behaviour ----
const sel = Buffer.from('dbce17ff', 'hex');
const word = (n) => { const w = Buffer.alloc(32); w.writeBigUInt64BE(BigInt(n), 24); return w; };
const hex = (s) => Buffer.from(s.slice(2), 'hex');
function calldata(scheme, commitment, digest, proof) {
  const pad = Buffer.alloc((32 - (proof.length % 32)) % 32);
  return Buffer.concat([sel, word(scheme), hex(commitment), hex(digest), word(128), word(proof.length), proof, pad]);
}
function call(input) {
  let memory, result = null;
  const inst = new WebAssembly.Instance(mod, {
    vm_hooks: {
      read_args: (ptr) => new Uint8Array(memory.buffer, ptr, input.length).set(input),
      write_result: (ptr, len) => { result = Buffer.from(new Uint8Array(memory.buffer, ptr, len)); },
      pay_for_memory_grow: () => {},
    },
  });
  memory = inst.exports.memory;
  let status;
  try { status = inst.exports.user_entrypoint(input.length); } catch (e) { return { trap: e.message }; }
  return { status, result };
}
const isTrue = (r) => r.status === 0 && r.result?.length === 32 && r.result[31] === 1 && r.result.subarray(0, 31).every((x) => x === 0);
const isFalse = (r) => r.status === 0 && r.result?.length === 32 && r.result.every((x) => x === 0);

for (const k of ['mldsa', 'slhdsa']) {
  const v = vectors[k];
  const proof = Buffer.concat([hex(v.publicKey), hex(v.signature)]);
  const t0 = performance.now();
  const ok = call(calldata(v.scheme, v.keyCommitment, v.digest, proof));
  check(`${k}: valid signature → true`, isTrue(ok), ok.trap ? `trap: ${ok.trap}` : `${(performance.now() - t0).toFixed(1)} ms`);
  const badDigest = '0x' + (BigInt(v.digest) ^ 1n).toString(16).padStart(64, '0');
  check(`${k}: other digest → false`, isFalse(call(calldata(v.scheme, v.keyCommitment, badDigest, proof))));
  const flipped = Buffer.from(proof); flipped[flipped.length - 40] ^= 0x01;
  check(`${k}: tampered signature → false`, isFalse(call(calldata(v.scheme, v.keyCommitment, v.digest, flipped))));
  const otherKey = k === 'mldsa' ? vectors.commitments.recoveryKey : vectors.commitments.masterKey;
  check(`${k}: wrong key commitment → false`, isFalse(call(calldata(v.scheme, otherKey, v.digest, proof))));
  check(`${k}: truncated proof → false`, isFalse(call(calldata(v.scheme, v.keyCommitment, v.digest, proof.subarray(0, proof.length - 1)))));
}
const ml = vectors.mldsa;
const mlProof = Buffer.concat([hex(ml.publicKey), hex(ml.signature)]);
check('ML-DSA proof presented as SLH-DSA → false', isFalse(call(calldata(1, ml.keyCommitment, ml.digest, mlProof))));
check('unknown scheme 7 → false', isFalse(call(calldata(7, ml.keyCommitment, ml.digest, mlProof))));
const wrongSel = calldata(0, ml.keyCommitment, ml.digest, mlProof); wrongSel[0] ^= 0xff;
check('wrong selector → revert', call(wrongSel).status === 1);
const badOffset = calldata(0, ml.keyCommitment, ml.digest, mlProof); badOffset.fill(0xff, 4 + 96, 4 + 128);
check('hostile proof offset → revert, no trap', call(badOffset).status === 1);
check('short calldata → revert', call(sel).status === 1);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
