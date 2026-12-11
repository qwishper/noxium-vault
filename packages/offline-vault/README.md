# @noxium/vault

Air-gapped post-quantum signer for [Noxium Vault](https://noxiumvault.org), a smart-contract vault on Robinhood Chain whose owner actions are authorised by post-quantum signatures that the chain verifies itself.

- **SLH-DSA-SHA2-128s** (FIPS 205, hash-based) signs every vault action by default: master, recovery and duress keys. The vault's Solidity verifier checks them on-chain.
- **ML-DSA-65** (FIPS 204) is available with `--scheme ml-dsa`.
- **ML-KEM-768** (FIPS 203) seals agent memory.
- One 24-word BIP-39 mnemonic derives every key. Each 25th word (passphrase) opens a separate vault: keep a secret one for the real vault and use another as a decoy.

Run it on a machine with networking off.

```sh
npm i -g @noxium/vault

noxium-vault new                                   # 24 words: write them on paper
noxium-vault keys --ask-passphrase --out keys.json # on-chain key commitments (public)
noxium-vault sign --action ADD_AGENT \
  --params '{"agent":"0x…","dailyCap":"10000000","restrictRecipients":false,"recipients":[]}' \
  --chain-id 4663 --vault 0x… --nonce 0 --policy 1 --ask-passphrase [--qr]
noxium-vault evac   --cold 0x… --tokens 0x… --chain-id 4663 --vault 0x… --nonce 1 --policy 1
noxium-vault duress --epoch 0 --chain-id 4663 --vault 0x… --nonce 0 --policy 1
noxium-vault decode --data 0x… --cold 0x…          # risk-check calldata before signing
```

Before signing, the CLI prints the network, vault, nonce, which key signs and a decoded risk summary, and waits for you to type `sign`. Unknown or missing fields are refused.

Actions: `ADD_AGENT`, `REVOKE_AGENT`, `SET_GUARDIAN`, `WITHDRAW`, `CANCEL_WITHDRAWAL`, `ARM_EVACUATION` (via `evac`), `ROTATE_KEYS`, `UNLOCK`. Recovery actions (`ROTATE_KEYS`, `UNLOCK`) use the vault's `recoveryNonce`; the rest use `actionNonce`.

Secrets: the mnemonic is typed hidden (or `NOXIUM_MNEMONIC`); the 25th word with `--ask-passphrase` (or `NOXIUM_PASSPHRASE`).

## Library

```ts
import { deriveVaultKeys, actionDigest, signAction, onchainProof, noxiumVaultAbi } from '@noxium/vault';
```

## Status

Internally audited (see `AUDIT.md` in the repository); no third-party audit yet. Start with small amounts.

MIT licensed.
