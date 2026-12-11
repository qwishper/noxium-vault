# Runbook mainnet — Noxium Vault di Robinhood Chain (4663)

Jangan isi vault dengan dana asli sebelum semua syarat di bawah tercentang.

## 1. Verifier: SLH-DSA on-chain (pengganti SP1)

SP1 tidak dipakai untuk mainnet. Gateway SP1 belum ada di chain 4663. Stylus juga tidak bisa dipakai: aktivasi program WASM di Robinhood Chain revert, sama seperti pause Stylus di Arbitrum One.

Penggantinya `src/verifiers/SlhDsaPQVerifier.sol`, yang memverifikasi SLH-DSA-SHA2-128s (FIPS 205) langsung di Solidity memakai precompile SHA-256.

- Tidak butuh prover, tidak perlu percaya ke relayer, dan tidak ada dependensi eksternal. Relayer hanya membayar gas.
- Biayanya sekitar 1,29 juta gas per verifikasi. `addAgent` totalnya sekitar 1,53 juta gas, dan proof-nya 7.888 byte calldata.
- Ketiga kunci vault (master, recovery, duress) memakai SLH-DSA. Ini profil default CLI (`--scheme slh-dsa`).
- Sudah dites dengan:
  - vektor yang dicek silang dengan Rust `fips205`;
  - 6 vektor tambahan;
  - tanda tangan yang diubah di setiap region;
  - fuzz 256 run;
  - e2e di anvil (CLI → vault);
  - e2e di browser (`/connect` → relayer → vault).

Alternatif Stylus (Rust/WASM) tetap ada di `packages/stylus-verifier` dan sudah lolos tes offline. Ini bisa dipakai kalau aktivasi Stylus nanti dibuka lagi.

## 2. Syarat sebelum deploy

| # | Syarat | Status |
|---|---|---|
| 1 | Verifier PQ asli | Selesai (SlhDsaPQVerifier) |
| 2 | Alamat USDG mainnet `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` ("Global Dollar", 6 desimal, kontrak proxy) | Sudah dicek on-chain; konfirmasi sekali lagi di dokumentasi Robinhood/Paxos |
| 3 | Simulasi deploy di fork mainnet (vault pasca-audit + timelock): sekitar 5,0 juta gas ≈ 0,0002 ETH | Lulus |
| 4 | Audit internal selesai, dan temuan High/Critical sudah diperbaiki | Selesai (lihat AUDIT.md) |
| 5 | Upacara kunci: mnemonic dibuat di mesin offline dan ditulis di kertas, kata ke-25 untuk decoy dipilih, cold address berupa hardware wallet atau Safe | Belum |
| 6 | Wallet deployer berupa Foundry keystore dengan saldo sekitar 0,002 ETH di chain 4663 | Belum |

`DeployMainnet.s.sol` menolak jalan kalau salah satu kondisi ini terjadi:
- chain-nya bukan 4663;
- USDG tidak punya kode, atau desimalnya bukan 6;
- ada commitment kunci yang nol atau dobel;
- cold address nol;
- verifier yang baru di-deploy gagal self-test (harus menerima tanda tangan yang valid dan menolak digest yang salah).

## 3. Urutan deploy

```sh
# di mesin offline
noxium-vault new
noxium-vault keys --out keys.json          # hasilnya masterScheme: 1 (SLH-DSA)

# di mesin online
cast wallet import deployer --interactive
cd packages/contracts
export ROBINHOOD_MAINNET_RPC=https://rpc.mainnet.chain.robinhood.com
USDG_ADDRESS=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168 \
MASTER_KEY=0x... RECOVERY_KEY=0x... DURESS_KEY=0x... COLD_ADDRESS=0x... \
forge script script/DeployMainnet.s.sol:DeployMainnet --rpc-url robinhood_mainnet --account deployer   # simulasi dulu
# kalau output simulasinya benar, ulangi dengan --broadcast
```

API relayer untuk mainnet: `RPC_URL=https://rpc.mainnet.chain.robinhood.com CHAIN_ID=4663 VERIFIER_MODE=onchain`. Isi `RELAYER_KEY` dengan kunci khusus relayer yang saldonya sedikit, cukup untuk gas.

## 4. Setelah deploy

1. Buka `/connect`, lalu baca vault. Pastikan cold address, USDG, nonce, dan `masterScheme = 1` sudah benar.
2. Isi vault dengan nominal kecil dulu.
3. Jalankan `ADD_AGENT` dengan cap kecil (misalnya 5 USDG/hari) dan daftar penerima yang dibatasi. Agent baru bisa bayar 24 jam setelahnya.
4. Jalankan `noxium-vault evac`, kirim hasilnya lewat relayer, lalu `SET_GUARDIAN` untuk kunci guardian.
5. Jalankan `noxium-guardian --config watch.json --dry-run` minimal 24 jam dan cek pembacaan monitornya.
6. Hapus `--dry-run`, lalu pasang `NOXIUM_ALERT_WEBHOOK`.
7. Setelah itu baru naikkan saldo dan cap secara bertahap.

## 5. Audit internal

Hasil audit internal: lihat `AUDIT.md` (semua temuan high/medium sudah diperbaiki; sisa risiko dan langkah runbook ada di sana).
