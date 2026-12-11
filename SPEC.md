# NOXIUM VAULT MCP — Spesifikasi Revisi (setia ke prompt awal, versi yang bisa dibangun)

Semua fitur dan nama dari prompt awal **dipertahankan**. Yang diganti hanya *cara implementasinya*
supaya benar-benar jalan dan klaimnya bisa dipertanggungjawabkan.

## Pemetaan: Prompt Awal → Implementasi Alternatif

| Fitur prompt awal | Masalah | Implementasi alternatif |
|---|---|---|
| ZK-Compressed PQ Relayer (<250k gas) | EVM tidak bisa verifikasi ML-DSA; relayer yang hanya "attest" pakai ECDSA = tidak PQ | **zkVM (SP1 / RISC Zero)**: verifikasi ML-DSA-65 / SLH-DSA ditulis di Rust (crate `fips204`/`ml-dsa`), dibuktikan di zkVM, proof Groth16 diverifikasi on-chain (~250–300k gas). Dev mode pakai mock verifier. Opsi B: **Arbitrum Stylus** verifier on-chain kalau Robinhood Chain mendukung. |
| Pre-Signed Quantum Evacuation Tx | Raw tx EVM terikat nonce → basi | **EvacuationOrder** bertanda tangan ML-DSA (domain: chainId, vault, coldAddress, policyVersion). Saat setup, order diverifikasi via ZK proof lalu hash-nya di-*arm* on-chain. Saat darurat, siapa pun (guardian/MCP) cukup panggil `triggerEvacuation()` — dana hanya bisa ke cold address. |
| `pq_qaoa_optimize` | QAOA di CPU klasik bukan "quantum advantage" | **QAOA asli disimulasikan** (statevector, ≤16 aset, portfolio sebagai QUBO) + backend opsional ke hardware kuantum nyata (IBM Quantum / AWS Braket). Output dibandingkan dengan solver klasik. Label: "QAOA (simulated / QPU optional)". |
| QRNG anti-MEV | Keacakan tidak menyembunyikan tx publik | QRNG (ANU QRNG API, fallback `crypto.getRandomValues`) untuk **mengacak ukuran & waktu potongan order (randomized TWAP)** agar pola strategi tidak bisa diprediksi/dicopy, + **commit-reveal** di `NoxiumVault` untuk rebalance besar. |
| Agent "tidak pegang kunci" | Agent tetap butuh kunci untuk transaksi kecil | **Hybrid scoped session key**: master = PQ (offline), agent = session key dengan cap harian on-chain + allowlist tujuan. Kebocoran session key = kerugian maksimal 1 hari cap. |
| Air-gapped Offline Wallet | Transfer data ke/dari mesin offline | CLI offline + **animated QR (UR / BC-UR)** untuk memindahkan unsigned/signed payload tanpa jaringan. Desktop (Tauri) menyusul. |
| `pq_pay_x402` | — | x402 standar; pembayaran lewat `NoxiumVault.agentPay()` dalam batas cap. |
| `pq_encrypt_memory` | — | ML-KEM-768 + AES-256-GCM (hybrid KEM-DEM). |
| `pq_scan_exposure` | — | EVM: `nonce > 0` → pubkey terekspos. Bitcoin: deteksi P2PK / reuse address / Taproot. |
| Duress PIN / passphrase ke-25 | — | BIP-39 passphrase → vault umpan; contract punya flag `duressLockdown`. |

## Hal yang wajib diverifikasi di Step 0 (sebelum coding)
- ✅ Chain ID: **mainnet 4663, testnet 46630**, RPC testnet `https://rpc.testnet.chain.robinhood.com`,
  explorer `explorer.testnet.chain.robinhood.com`, faucet `faucet.testnet.chain.robinhood.com`.
- Apakah Stylus aktif di Robinhood Chain.
- Apakah USDG ada di testnet; jika tidak → `MockUSDG`.
- Biaya gas verifier Groth16 SP1 vs RISC Zero di chain target.

## Struktur Monorepo (tetap sama dengan prompt awal)
- `packages/offline-vault` — `@noxium/vault`
- `packages/mcp-server` — `@noxium/mcp` (5 tool)
- `packages/contracts` — Foundry, `NoxiumVault.sol`
- `packages/zk-verifier` — **baru**: program zkVM Rust (ML-DSA/SLH-DSA verify)
- `apps/api` — relayer (generate proof), QAOA solver, demo x402
- `apps/web` — Next.js 15, Editorial Swiss-Grid

## Urutan build
1. Scaffold Turborepo + pnpm.
2. `NoxiumVault.sol` + tes Foundry (cap agent, rotasi kunci `policyVersion++`, duress lockdown, arm/trigger evakuasi) — verifier di-*mock* dulu lewat interface `IPQVerifier`.
3. `@noxium/vault` + `@noxium/mcp`.
4. `zk-verifier` (SP1) → ganti mock dengan verifier asli.
5. `apps/api` + `apps/web`.
