#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { writeFileSync } from 'node:fs';
import { encodeFunctionData, getAddress, isHex, toHex, type Address, type Hex } from 'viem';
import { noxiumVaultAbi } from './abi.js';
import { toVaultCall } from './calls.js';
import { commitment, commitments, deriveVaultKeys, isValidMnemonic, newMnemonic, type VaultKeys } from './keys.js';
import { ACTION_ROLE, actionDigest, duressDigest, evacuationOrderHash, type ActionName, type ActionParams } from './digest.js';
import { SCHEME, signAction, signDuress } from './sign.js';
import { decodeCalldata } from './decoder.js';
import { encodeFrames } from './qr.js';

const HELP = `noxium-vault — air-gapped post-quantum signer

USAGE
  noxium-vault new                         Generate a 24-word mnemonic
  noxium-vault keys    [--out keys.json]   Show on-chain key commitments
  noxium-vault sign    --action NAME --params JSON  <vault ctx>
  noxium-vault evac    --cold ADDR --tokens A,B [--native] [--salt HEX]  <vault ctx>
  noxium-vault duress  --epoch N  <vault ctx>
  noxium-vault decode  --data 0x… [--cold ADDR]
  noxium-vault memory-pubkey               ML-KEM-768 public key for the MCP server

VAULT CTX
  --chain-id 4663|46630 --vault 0x… --nonce N --policy N   (all required)
  ROTATE_KEYS / UNLOCK use the vault's recoveryNonce; other actions use actionNonce.
  --cold ADDR   your cold address, so payments elsewhere are flagged
  --yes         skip the typed confirmation (scripts only)

ROTATION
  NOXIUM_NEW_MNEMONIC (and NOXIUM_NEW_PASSPHRASE) hold the NEW keys; the CLI derives
  the new commitments itself instead of trusting hashes from the online machine.

KEY SCHEME
  --scheme slh-dsa   (default) master + duress keys are SLH-DSA-128s, verified fully on-chain
  --scheme ml-dsa    ML-DSA-65 master + duress keys (needs a prover, or the testnet mock verifier)
  Use the same --scheme for keys, sign, evac and duress.

SECRETS
  Mnemonic: env NOXIUM_MNEMONIC, else prompted on stdin.
  25th word: --ask-passphrase (typed hidden), or env NOXIUM_PASSPHRASE.
  Each 25th word opens its own vault: keep a secret one for the real vault, another for the decoy.

OUTPUT
  --qr   print animated-QR frames instead of raw JSON
  Actions: ADD_AGENT REVOKE_AGENT SET_GUARDIAN WITHDRAW CANCEL_WITHDRAWAL ARM_EVACUATION ROTATE_KEYS UNLOCK
`;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    action: { type: 'string' },
    params: { type: 'string' },
    'chain-id': { type: 'string' },
    vault: { type: 'string' },
    nonce: { type: 'string' },
    policy: { type: 'string', default: '1' },
    epoch: { type: 'string', default: '0' },
    cold: { type: 'string' },
    tokens: { type: 'string', default: '' },
    native: { type: 'boolean', default: false },
    salt: { type: 'string' },
    data: { type: 'string' },
    out: { type: 'string' },
    qr: { type: 'boolean', default: false },
    scheme: { type: 'string', default: 'slh-dsa' },
    yes: { type: 'boolean', default: false },
    'ask-passphrase': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2);

function emit(payload: unknown) {
  const text = json(payload);
  if (o.qr) {
    const frames = encodeFrames(text);
    console.log(`# ${frames.length} QR frame(s). Render each frame as a QR code in a loop.`);
    for (const f of frames) console.log(f);
  } else {
    console.log(text);
  }
}

function warnIfOnline() {
  const live = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && !i.internal);
  if (live.length > 0) {
    console.error(`⚠  This machine has ${live.length} active network interface(s). For real keys, disconnect before continuing.`);
  }
}

/** Reads a line from the terminal without echoing it. */
async function askHidden(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const w = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
  let shown = false;
  w._writeToOutput = (str: string) => {
    if (!shown) {
      process.stderr.write(str);
      shown = true;
    }
  };
  const answer = await rl.question(prompt);
  rl.close();
  process.stderr.write('\n');
  return answer;
}

function schemeOpt() {
  if (o.scheme !== 'slh-dsa' && o.scheme !== 'ml-dsa') throw new Error('--scheme must be slh-dsa or ml-dsa');
  return o.scheme === 'ml-dsa' ? SCHEME.ML_DSA_65 : SCHEME.SLH_DSA_128S;
}

async function loadKeys(): Promise<VaultKeys> {
  let m = process.env.NOXIUM_MNEMONIC;
  if (!m) m = await askHidden('Mnemonic (24 words, hidden): ');
  if (!isValidMnemonic(m)) throw new Error('invalid mnemonic');
  const pass = o['ask-passphrase'] ? await askHidden('25th word / passphrase (hidden): ') : (process.env.NOXIUM_PASSPHRASE ?? '');
  if (pass) console.error('! A passphrase (25th word) is in use: these are the keys of the vault behind it.');
  return deriveVaultKeys(m, pass, schemeOpt());
}

const fingerprint = (h: string) => h.slice(0, 10) + '…' + h.slice(-4);

/** Shows what is about to be signed and waits for a typed confirmation on the terminal. */
async function confirm(lines: string[]) {
  console.error(['', '──── about to sign ────', ...lines, '───────────────────────'].join('\n'));
  if (o.yes) return;
  if (!process.stdin.isTTY) throw new Error('refusing to sign without confirmation: run it in a terminal, or pass --yes only from a script you trust');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const a = await rl.question('Type "sign" to sign this: ');
  rl.close();
  if (a.trim() !== 'sign') throw new Error('not signed');
}

function header(c: { chainId: bigint; vault: Address; actionNonce: bigint; policyVersion: bigint }, k: VaultKeys, role: 'master' | 'recovery' | 'duress') {
  const net = c.chainId === 4663n ? 'Robinhood Chain MAINNET (4663)' : c.chainId === 46630n ? 'Robinhood Chain testnet (46630)' : `chain ${c.chainId}`;
  const key = role === 'recovery' ? k.recovery : role === 'duress' ? k.duress : k.master;
  const cm = commitment(key.publicKey);
  return [`network : ${net}`, `vault   : ${c.vault}`, `nonce   : ${c.actionNonce}   policy: ${c.policyVersion}`, `key     : ${role} ${fingerprint(cm)} (compare with the vault's ${role}Key)`];
}

function need(name: keyof typeof o): string {
  const v = o[name];
  if (v === undefined || v === '') throw new Error(`missing --${name}`);
  return String(v);
}

function ctx() {
  return {
    chainId: BigInt(need('chain-id')),
    vault: getAddress(need('vault')),
    actionNonce: BigInt(need('nonce')),
    policyVersion: BigInt(need('policy')),
  };
}

const BIG = new Set(['dailyCap', 'amount', 'id']);

/** Exact fields each action accepts in --params. ARM_EVACUATION is signed through `evac` only. */
const FIELDS: Record<ActionName, { required: string[]; optional?: string[] }> = {
  ADD_AGENT: { required: ['agent', 'dailyCap', 'restrictRecipients', 'recipients'] },
  REVOKE_AGENT: { required: ['agent'] },
  SET_GUARDIAN: { required: ['guardian', 'enabled'] },
  WITHDRAW: { required: ['token', 'to', 'amount'] },
  CANCEL_WITHDRAWAL: { required: ['id'] },
  ARM_EVACUATION: { required: [] },
  ROTATE_KEYS: { required: ['coldAddress'], optional: ['masterKey', 'recoveryKey', 'duressKey'] },
  UNLOCK: { required: [] },
};

function parseAction(name: string, raw: string): ActionParams {
  if (!(name in ACTION_ROLE)) throw new Error(`unknown action ${name}`);
  if (name === 'ARM_EVACUATION') throw new Error('sign evacuation orders with `noxium-vault evac` so the order itself is shown and checked');
  const p = JSON.parse(raw || '{}', (k, v) => (BIG.has(k) ? BigInt(v) : v));
  if (typeof p !== 'object' || p === null || Array.isArray(p)) throw new Error('--params must be a JSON object');
  const spec = FIELDS[name as ActionName];
  const allowed = new Set([...spec.required, ...(spec.optional ?? [])]);
  for (const k of Object.keys(p)) if (!allowed.has(k)) throw new Error(`--params: unexpected field "${k}" for ${name}`);
  for (const k of spec.required) if (p[k] === undefined) throw new Error(`--params: missing "${k}" for ${name}`);
  for (const k of ['restrictRecipients', 'enabled']) if (k in p && typeof p[k] !== 'boolean') throw new Error(`--params: "${k}" must be true or false`);
  for (const k of ['agent', 'guardian', 'token', 'to', 'coldAddress']) if (p[k]) p[k] = getAddress(p[k]);
  if (p.recipients) {
    if (!Array.isArray(p.recipients)) throw new Error('--params: recipients must be an array');
    p.recipients = p.recipients.map((a: string) => getAddress(a));
  }
  return { ...p, action: name as ActionName } as ActionParams;
}

/** ROTATE_KEYS: the new keys are derived HERE from a second mnemonic, never taken on trust from the online machine. */
function rotationKeys(p: Record<string, unknown>) {
  const m = process.env.NOXIUM_NEW_MNEMONIC;
  if (!m || !isValidMnemonic(m)) throw new Error('ROTATE_KEYS needs NOXIUM_NEW_MNEMONIC (the new 24 words, made with `noxium-vault new` on this machine)');
  const next = commitments(deriveVaultKeys(m, process.env.NOXIUM_NEW_PASSPHRASE ?? '', schemeOpt()));
  for (const k of ['masterKey', 'recoveryKey', 'duressKey'] as const) {
    if (p[k] !== undefined && String(p[k]).toLowerCase() !== next[k].toLowerCase()) throw new Error(`--params ${k} does not match the key derived from NOXIUM_NEW_MNEMONIC`);
    p[k] = next[k];
  }
}

async function main() {
  const cmd = positionals[0];
  if (!cmd || o.help) return console.log(HELP);

  switch (cmd) {
    case 'new': {
      warnIfOnline();
      const m = newMnemonic();
      console.log(m);
      console.error('\nWrite these 24 words on paper. Anyone with them controls the vault.');
      console.error('Pick a separate 25th word (passphrase) to open a decoy vault under duress.');
      return;
    }
    case 'keys': {
      const k = await loadKeys();
      const c = commitments(k);
      const out = {
        ...c,
        masterScheme: k.masterScheme,
        publicKeys: {
          master: toHex(k.master.publicKey),
          recovery: toHex(k.recovery.publicKey),
          duress: toHex(k.duress.publicKey),
          memory: toHex(k.memory.publicKey),
        },
      };
      if (o.out) {
        writeFileSync(o.out, json(out));
        console.error(`public keys written to ${o.out}`);
      }
      return emit({ ...c, masterScheme: k.masterScheme });
    }
    case 'sign': {
      warnIfOnline();
      const p = parseAction(need('action'), o.params ?? '{}');
      if (p.action === 'ROTATE_KEYS') rotationKeys(p as unknown as Record<string, unknown>);
      const k = await loadKeys();
      const c = ctx();
      const digest = actionDigest(c, p);
      const call = toVaultCall(p);
      const d = decodeCalldata(encodeFunctionData({ abi: noxiumVaultAbi, functionName: call.functionName, args: [...call.args, '0x'] } as never), {
        coldAddress: o.cold ? getAddress(o.cold) : undefined,
      });
      await confirm([...header(c, k, ACTION_ROLE[p.action]), `action  : ${p.action} → ${call.functionName}  (risk: ${d.risk.toUpperCase()})`, ...d.warnings.map((w) => '  - ' + w)]);
      return emit({ action: p.action, params: p, signed: signAction(k, p.action, digest) });
    }
    case 'evac': {
      warnIfOnline();
      const c = ctx();
      const order = {
        coldAddress: getAddress(need('cold')) as Address,
        tokens: (o.tokens ?? '').split(',').filter(Boolean).map((t) => getAddress(t)) as Address[],
        includeNative: !!o.native,
        policyVersion: c.policyVersion,
        salt: (o.salt && isHex(o.salt) ? o.salt : toHex(crypto.getRandomValues(new Uint8Array(32)))) as Hex,
      };
      const orderHash = evacuationOrderHash(c, order);
      const k = await loadKeys();
      const digest = actionDigest(c, { action: 'ARM_EVACUATION', orderHash });
      await confirm([
        ...header(c, k, 'master'),
        'action  : ARM_EVACUATION',
        `  - guardians will be able to move everything below to ${order.coldAddress}, which must be your cold address`,
        `  - tokens: ${order.tokens.join(', ') || '(none)'}${order.includeNative ? ' + all ETH' : ''}`,
      ]);
      return emit({ order, orderHash, signed: signAction(k, 'ARM_EVACUATION', digest) });
    }
    case 'duress': {
      warnIfOnline();
      const k = await loadKeys();
      const dctx = {
        chainId: BigInt(need('chain-id')),
        vault: getAddress(need('vault')),
        actionNonce: BigInt(need('epoch')),
        policyVersion: BigInt(need('policy')),
      };
      await confirm([...header(dctx, k, 'duress'), 'action  : DURESS canary (anyone holding it can lock the vault; give it to people you trust)']);
      const digest = duressDigest({
        chainId: BigInt(need('chain-id')),
        vault: getAddress(need('vault')),
        lockdownEpoch: BigInt(need('epoch')),
        policyVersion: BigInt(need('policy')),
      });
      return emit({ canary: 'DURESS_LOCKDOWN', signed: signDuress(k, digest) });
    }
    case 'decode': {
      const r = decodeCalldata(need('data') as Hex, { coldAddress: o.cold ? getAddress(o.cold) : undefined });
      return console.log(json(r));
    }
    case 'memory-pubkey': {
      const k = await loadKeys();
      return console.log(toHex(k.memory.publicKey));
    }
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(`error: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
});
