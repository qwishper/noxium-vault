import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kem } from '@noxium/vault';
import { hexToBytes, toHex, type Hex } from 'viem';

/**
 * Two modes:
 *  - "agent": sealed to a local ML-KEM-768 key the agent can open again (encryption at rest).
 *  - "vault": sealed to the OFFLINE vault's ML-KEM key; the agent can write but never read back.
 */
export type MemoryMode = 'agent' | 'vault';

const NAME = /^[a-zA-Z0-9._-]{1,64}$/;

export class MemoryStore {
  constructor(private home: string, private vaultPublicKey?: Hex) {}

  private dir() {
    const d = join(this.home, 'memory');
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
    return d;
  }

  private agentKeys() {
    const file = join(this.home, 'memory.key.json');
    if (!existsSync(file)) {
      if (!existsSync(this.home)) mkdirSync(this.home, { recursive: true });
      const k = kem.generateMemoryKeys();
      writeFileSync(file, JSON.stringify({ publicKey: toHex(k.publicKey), secretKey: toHex(k.secretKey) }), { mode: 0o600 });
      try {
        chmodSync(file, 0o600);
      } catch {
        /* best effort on Windows */
      }
    }
    const j = JSON.parse(readFileSync(file, 'utf8')) as { publicKey: Hex; secretKey: Hex };
    return { publicKey: hexToBytes(j.publicKey), secretKey: hexToBytes(j.secretKey) };
  }

  write(name: string, text: string, mode: MemoryMode = 'agent') {
    if (!NAME.test(name)) throw new Error('name must be 1–64 chars of a-z, 0-9, . _ -');
    let pk: Uint8Array;
    if (mode === 'vault') {
      if (!this.vaultPublicKey) throw new Error('NOXIUM_MEMORY_PUBKEY (from `noxium-vault memory-pubkey`) is not set');
      pk = hexToBytes(this.vaultPublicKey);
    } else {
      pk = this.agentKeys().publicKey;
    }
    const blob = kem.seal(text, pk, `${mode}:${name}`);
    const path = join(this.dir(), `${name}.qam.json`);
    writeFileSync(path, JSON.stringify(blob));
    return { name, mode, path, bytes: Buffer.byteLength(text), alg: blob.alg };
  }

  read(name: string) {
    if (!NAME.test(name)) throw new Error('invalid name');
    const path = join(this.dir(), `${name}.qam.json`);
    if (!existsSync(path)) throw new Error(`no memory named ${name}`);
    const blob = JSON.parse(readFileSync(path, 'utf8')) as kem.SealedBlob;
    if (blob.aad?.startsWith('vault:')) throw new Error('sealed to the offline vault key: only the vault owner can open it');
    // the AAD binds the blob to its name: a renamed or swapped file fails here (audit L5)
    if (blob.aad !== `agent:${name}`) throw new Error(`memory file ${name} was sealed under a different name (${blob.aad ?? 'none'})`);
    return kem.open(blob, this.agentKeys().secretKey).toString('utf8');
  }

  list() {
    return readdirSync(this.dir())
      .filter((f) => f.endsWith('.qam.json'))
      .map((f) => {
        const blob = JSON.parse(readFileSync(join(this.dir(), f), 'utf8')) as kem.SealedBlob;
        return { name: f.replace(/\.qam\.json$/, ''), mode: blob.aad?.split(':')[0] ?? 'agent' };
      });
  }
}
