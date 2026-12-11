# Noxium Vault

Offline post-quantum vault + MCP tools for AI agents, on Robinhood Chain (mainnet 4663, testnet 46630).
Live: https://noxiumvault.org · npm: `@noxium/vault`, `@noxium/mcp` · Lisensi MIT.
Status: **audit internal selesai ([AUDIT.md](AUDIT.md)), siap deploy mainnet.** Withdraw ke selain cold address dan agent baru menunggu 24 jam on-chain. Tanda tangan PQ diverifikasi langsung on-chain oleh `SlhDsaPQVerifier` (SLH-DSA-SHA2-128s di Solidity, ~1,29 juta gas). Rencana mainnet: lihat [MAINNET.md](MAINNET.md).

## Isi monorepo

| Path | Isi | Tes |
|---|---|---|
| `packages/contracts` | `NoxiumVault.sol` (cap harian agent, `masterScheme`, rotasi kunci, duress lockdown, evakuasi ke cold address), `verifiers/SlhDsaPQVerifier.sol` (FIPS 205 on-chain), `SP1PQVerifier.sol`, mocks, `DeployMainnet.s.sol` (tanpa mock, preflight + self-test verifier) | 71 Foundry |
| `packages/offline-vault` | `@noxium/vault` + CLI `noxium-vault`: seed 24 kata → kunci SLH-DSA-128s (default) atau ML-DSA-65 (`--scheme ml-dsa`), ML-KEM-768, decoy vault (kata ke-25), decoder anti-phishing, frame QR, enkripsi memori | 44 (termasuk e2e verifikasi on-chain di anvil) |
| `packages/mcp-server` | `@noxium/mcp`: `pq_scan_exposure`, `pq_qaoa_optimize`, `pq_encrypt_memory`, `pq_pay_x402`, `pq_guardian_evacuate`, daemon `noxium-guardian` (watcher 24 jam: price feed, saldo pool, pause, DefiLlama) | 42 (termasuk lewat MCP client asli + anvil) |
| `packages/zk-verifier` | `core/` verifikasi PQ di Rust (dicek silang dengan tanda tangan TypeScript), `program/` guest SP1 | 5 Rust |
| `packages/stylus-verifier` | Verifier PQ versi Arbitrum Stylus (Rust/WASM, 14 KB). Cadangan: aktivasi Stylus di Robinhood Chain sedang diblok | harness WASM 21 cek |
| `apps/api` | Hono: `/relay` (relayer PQ, mode `onchain`/`mock`, bisa langsung kirim aksi vault dari output CLI), `/vault/:address` (status vault + agent), `/x402/feeds/rwa`, `/qaoa`, `/exposure/:address`; `pnpm devnet` (anvil + vault + API lokal) | 22 |
| `apps/web` | Landing Next.js 15, scanner live, `/connect` (onboarding: baca vault, bikin perintah sign, kirim via relayer, config MCP, guardian) | e2e Playwright manual |

## Jalanin

```bash
pnpm install
cd packages/offline-vault && pnpm build && cd ../mcp-server && pnpm build && cd ../../apps/api && pnpm build && cd ../..

# web  → http://localhost:3100
pnpm --filter @noxium/web dev
# api  → http://localhost:3101
node apps/api/dist/index.js

# semua tes
cd packages/contracts && forge test
pnpm --filter @noxium/vault test
pnpm --filter @noxium/mcp test
pnpm --filter @noxium/api test
cd packages/zk-verifier/core && cargo test --release
```

Tes TS butuh `anvil` (Foundry) dan artefak `forge build`.

## Pakai di Claude Code / Cursor

`.mcp.json` (Claude Code) atau `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "noxium": {
      "command": "npx",
      "args": ["-y", "@noxium/mcp"],
      "env": {
        "NOXIUM_CHAIN_ID": "4663",
        "NOXIUM_VAULT": "0x…",
        "NOXIUM_SESSION_KEY": "/path/to/session.key",
        "NOXIUM_EVAC_ORDER": "/path/to/evac.json"
      }
    }
  }
}
```

Env lain: `NOXIUM_RPC_URL`, `NOXIUM_SCAN_RPCS` (`nama=url,…`), `NOXIUM_MEMORY_PUBKEY` (dari `noxium-vault memory-pubkey`), `NOXIUM_QRNG_URL` (kosongkan untuk pakai RNG OS), `NOXIUM_HOME`.
`pq_scan_exposure` dan `pq_qaoa_optimize` jalan tanpa vault.

## Alur offline

```bash
noxium-vault new                                   # tulis 24 kata di kertas
NOXIUM_MNEMONIC="…" noxium-vault keys              # commitment untuk constructor vault
noxium-vault sign --action ADD_AGENT --params '{"agent":"0x…","dailyCap":"10000000","restrictRecipients":true,"recipients":["0x…"]}' \
  --vault 0x… --nonce 0 --policy 1 --qr            # keluar sebagai frame QR
noxium-vault evac --cold 0x… --tokens 0xUSDG --vault 0x… --nonce 1 --policy 1 > evac.json
noxium-vault duress --vault 0x… --epoch 0 --policy 1   # canary duress, simpan di guardian
```

Output JSON `sign`/`evac` ditempel di `/connect` (atau `POST /relay` dengan `submit: true`): relayer cek tanda tangan PQ, cocokkan digest dengan nonce vault saat ini, lalu kirim transaksinya.

## Devnet lokal

```bash
cd apps/api && pnpm build && ANVIL_PORT=8545 PORT=3102 pnpm devnet
```

Mencetak alamat vault (isi 100 USDG mock) dan mnemonic tes publik. Jangan pakai kunci ini di mana pun selain lokal.

## Guardian daemon

```bash
NOXIUM_VAULT=0x… NOXIUM_GUARDIAN_KEY=guardian.key NOXIUM_EVAC_ORDER=evac.json \
  noxium-guardian --config watch.json --dry-run
```

Contoh `watch.json` ada di halaman `/connect` langkah 6.

## Yang belum

- **Audit internal** (sedang berjalan, hasilnya ke `AUDIT.md`), lalu deploy mainnet sesuai [MAINNET.md](MAINNET.md) dengan keystore lu.
- ML-DSA on-chain (opsional): butuh prover SP1 atau aktivasi Stylus dibuka lagi. Default sekarang semua kunci SLH-DSA.
- **Publish npm** `@noxium/vault` dan `@noxium/mcp` (paket sudah siap; butuh akun npm dan pilihan lisensi).
- `pq_pay_x402` memakai skema `noxium-vault` (bayar lewat `agentPay`), bukan skema `exact`/EIP-3009 standar x402.
- Render QR beneran di CLI, aplikasi desktop (Tauri).
