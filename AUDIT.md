# Audit internal Noxium Vault

Tanggal: 11 Desember 2026. Cakupan: `packages/contracts` (vault + verifier SLH-DSA), `packages/offline-vault` (CLI signer), `apps/api` (relayer + merchant x402), `packages/mcp-server` (tools + daemon guardian).

Metode: dua review independen (on-chain dan off-chain), lalu tiap temuan diperbaiki dan dikunci dengan tes regresi. **Ini audit internal, bukan audit pihak ketiga.** Untuk dana besar, tetap pakai auditor eksternal.

## Hasil tes setelah perbaikan

| Paket | Tes |
|---|---|
| Foundry (vault, verifier, deploy, perbaikan audit, timelock) | 71 lulus |
| `@noxium/vault` (CLI, e2e on-chain di anvil) | 44 lulus |
| `@noxium/mcp` (tools, watcher, lewat MCP client asli) | 42 lulus |
| `apps/api` (relayer, x402, perbaikan audit) | 22 lulus |
| Rust core SLH-DSA | 5 lulus |
| Harness Stylus (cadangan) | 21 lulus |
| E2e browser `/connect` → CLI → relayer → vault (devnet) | lulus |
| Simulasi `DeployMainnet` di fork chain 4663 | lulus, ~5,0 juta gas ≈ 0,0002 ETH |

## Verifier SLH-DSA-SHA2-128s (Solidity)

Dicek baris per baris terhadap FIPS 205 (FORS, WOTS+, XMSS, hypertree, ADRS terkompresi, M' mode murni dengan context `noxium/v1`). **Tidak ada temuan.** Cocok dengan vektor `@noxium/vault` dan Rust core; tiap byte tanda tangan yang diubah ditolak (fuzz). Biaya verifikasi sekitar 1,29 juta gas.

## Kontrak `NoxiumVault`

| ID | Tingkat | Masalah | Status |
|---|---|---|---|
| H-1 | High | Tanda tangan recovery (rotasi, unlock) memakai nonce yang sama dengan aksi master, jadi master curian bisa membakar nonce dan menggagalkan recovery; guardian juga bisa dinonaktifkan saat lockdown | Diperbaiki: `recoveryNonce` terpisah; `setGuardian`/`armEvacuation` ditolak saat terkunci |
| M-1 | Medium | Evakuasi gagal total kalau satu token revert (misal USDG membekukan alamat) | Diperbaiki: tiap aset disapu terpisah, gagal → event `EvacuationAssetFailed`, sisanya tetap jalan |
| M-2 | Medium | Allowlist penerima lama tetap berlaku setelah agent ditambah ulang; `spent` ter-reset | Diperbaiki: `recipientEpoch` per agent; `spent` dipertahankan |
| M-3 | Medium | Agent dan guardian tetap hidup setelah rotasi kunci | Diperbaiki: `authEpoch` naik saat rotasi → semua agent/guardian lama mati |
| L-1 | Low | Order evakuasi bisa ditembak ulang setelah unlock | Diperbaiki: order terikat `lockdownEpoch` |
| L-2 | Low | Cap harian bisa dipakai 2x di sekitar tengah malam | Diperbaiki: token bucket (isi ulang linier per 24 jam) |
| L-3 | Low | Kunci nol / kembar diterima | Diperbaiki: `_checkKeys` di constructor dan rotasi |
| L-5 | Low | `unlock` bisa dipanggil saat tidak terkunci | Diperbaiki: `NotLockedDown` |
| I-4 | Info | Event kurang lengkap | Diperbaiki (`AgentAdded`, `KeysRotated`, `EvacuationArmed`) |

## Off-chain

| ID | Tingkat | Masalah | Status |
|---|---|---|---|
| H1 | High | CLI menandatangani JSON apa adanya tanpa konfirmasi | Diperbaiki: field ketat per aksi, ringkasan (jaringan, vault, nonce, sidik jari kunci, risiko) + ketik `sign`; `--chain-id` wajib; mnemonic diketik tersembunyi |
| H2 | High | Relayer bisa dikuras gas lewat vault milik penyerang | Diperbaiki: `VAULT_ALLOWLIST` (kosong = tidak kirim tx), satu digest satu kiriman, rate limit, `VERIFIER_MODE` ketat, mode mock ditolak di 4663 |
| H3 | High | Merchant x402 menerima event `AgentPaid` dari kontrak palsu | Diperbaiki: wajib ada `Transfer` dari kontrak USDG asli, vault → merchant, nilai ≥ harga |
| M1 | Medium | Body/hex tanpa batas, `/qaoa` bisa dibuat berat | Diperbaiki: body maks 96 KB, panjang kunci/tanda tangan persis per skema, `/qaoa` maks 10 aset + rate limit |
| M2 | Medium | Watcher membandingkan ke puncak, satu lonjakan bisa memicu evakuasi | Diperbaiki: baseline median, minimal 3 sampel; TVL DefiLlama tidak dipakai sebagai outflow absolut |
| M3 | Medium | Config watcher tanpa validasi (NaN memicu semua aturan); feed basi/nol dianggap data | Diperbaiki: validasi angka ketat; feed basi/nol = degraded + alert, bukan pemicu |
| M5 | Medium | `pq_pay_x402` bisa diarahkan ke alamat lokal/privat, ikut redirect, bayar dua kali | Diperbaiki: tolak IP privat/lokal (termasuk DNS), `redirect: manual`, cek skema+jaringan, catatan pembayaran 24 jam |
| M6 | Medium | Decoder meremehkan risiko beberapa aksi | Diperbaiki |
| L1 | Low | Balapan replay pembayaran x402 | Diperbaiki: hash tx dipesan sebelum await |
| L3 | Low | Model bisa memasok threshold sendiri; hash order dipercaya dari file | Diperbaiki: threshold tetap; hash dihitung ulang dari order |
| L4 | Low | Guardian memakai kunci sesi agent | Diperbaiki: `NOXIUM_GUARDIAN_KEY` wajib dan harus beda |
| L5 | Low | File memori bisa ditukar namanya | Diperbaiki: AAD harus `agent:<nama>` |
| L2, L6 | Low | Prompt mnemonic terlihat; ringkasan tanpa nonce | Diperbaiki |

## Timelock 24 jam (ditambahkan setelah audit)

Sisa risiko terbesar dari audit pertama: master key curian bisa langsung menarik dana. Sekarang:

- `withdraw` ke cold address tetap langsung; ke alamat lain masuk antrean `WITHDRAW_DELAY` = 24 jam, lalu siapa saja boleh memanggil `executeWithdrawal(id)`.
- Antrean batal kalau vault di-lockdown lalu di-unlock (`lockdownEpoch`) atau kunci dirotasi (`authEpoch`). Selama terkunci tidak bisa dieksekusi.
- `addAgent` (agent baru atau diubah) baru bisa `agentPay` 24 jam kemudian (`activeFrom`). Tanpa ini, master key curian bisa menambah dirinya sebagai agent tanpa batas dan langsung membayar diri sendiri.
- Daemon `noxium-guardian` mengirim alert untuk setiap withdrawal yang masuk antrean dan setiap `AgentAdded`, dan melanjutkan dari blok terakhir setelah restart.

Review independen kedua atas timelock tidak menemukan jalan untuk memindahkan dana ke alamat selain cold dalam < 24 jam. Temuannya diperbaiki:

| # | Masalah | Perbaikan |
|---|---|---|
| 1 | Master key curian bisa mematikan guardian lalu menunggu 24 jam tanpa diawasi | Menghapus guardian juga menunggu 24 jam (`GuardianRemovalScheduled`) |
| 2 | Agent buatan penyerang selamat kalau owner hanya `unlock` tanpa rotasi | `unlock` mematikan semua agent; agent asli ditambah ulang |
| 3 | `addAgent` ulang bisa dipakai untuk menahan agent asli (griefing) | Diterima; tidak ada dana yang bisa dicuri |
| 5 | Owner tidak bisa membatalkan withdrawal yang salah | Aksi baru `CANCEL_WITHDRAWAL` (master key) |
| 6 | Withdrawal yang gagal kirim tetap bisa dieksekusi selamanya | Kedaluwarsa 7 hari setelah `readyAt` |

Respons kalau ada alert yang bukan dari lu: kirim canary duress (atau guardian lockdown) → `rotateKeys` dengan recovery key → `unlock`. Semua antrean dan agent lama mati.

## Sisa risiko

1. **Decoy passphrase (M4): tetap sesuai desain awal.** Kata ke-25 yang berbeda membuka vault decoy. Kodenya simetris: vault asli juga boleh memakai kata ke-25 rahasia, dan itu yang disarankan (lihat runbook). Seed tanpa kata ke-25 bisa dipakai sebagai decoy.
2. **Recovery key adalah akar kepercayaan.** Kalau recovery key ikut dicuri bersama master key, penyerang bisa `unlock`/rotasi. Simpan terpisah dari master (mesin/kertas berbeda).
3. **Stylus/SP1 tidak dipakai.** Verifikasi PQ jalan di Solidity murni (~1,29 juta gas). Aktivasi Stylus sedang dijeda di jaringan Arbitrum (termasuk Robinhood Chain), dan gateway SP1 tidak ada di 4663.

## Runbook wajib

- Upacara kunci: pakai kata ke-25 rahasia untuk vault asli; seed tanpa kata ke-25 (atau kata lain) dijadikan decoy berisi sedikit dana.
- Jalankan `noxium-guardian` dengan `NOXIUM_ALERT_WEBHOOK` aktif: alert withdrawal/agent baru harus sampai ke lu dalam 24 jam.
- Agent baru dan perubahan cap baru aktif 24 jam setelah tx `addAgent`; rencanakan onboarding.

- Setelah `rotateKeys`: semua agent dan guardian mati. Tambah ulang lewat `addAgent`/`setGuardian` dengan kunci baru, lalu **arm ulang order evakuasi** (order lama tidak lagi cocok dengan `policyVersion`).
- Sebelum `unlock`: pastikan penyebab lockdown sudah beres; order evakuasi lama mati saat unlock dan harus di-arm ulang.
- Sebelum isi dana: cek cold address tidak dibekukan oleh penerbit USDG, lalu uji `triggerEvacuation` dengan jumlah kecil.
- Relayer produksi: isi `VAULT_ALLOWLIST` hanya dengan vault milik sendiri, `VERIFIER_MODE=onchain`.
