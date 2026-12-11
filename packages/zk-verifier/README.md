# zk-verifier

Makes ML-DSA-65 / SLH-DSA-128s signatures checkable on an EVM chain.

| Part | Status |
|---|---|
| `core/` — verification logic (`fips204`, `fips205`, keccak commitment, public-values layout) | ✅ built, tested against signatures produced by `@noxium/vault` (TypeScript/noble) |
| `program/` — SP1 guest wrapping `core` | ✍️ written, needs the SP1 toolchain to build |
| `packages/contracts/src/SP1PQVerifier.sol` — on-chain adapter implementing `IPQVerifier` | ✅ built, tested with a mock SP1 verifier |
| Host/prover service (call SP1 prover network, return Groth16 proof to `apps/api /relay`) | ⏳ next step |

Public values = `abi.encode(uint8 scheme, bytes32 keyCommitment, bytes32 digest)` (96 bytes).
Signatures use FIPS 204/205 context string `noxium/v1`.

```bash
cd core && cargo test --release
```

To go live: install SP1 (`sp1up`), `cargo prove build` in `program/`, read the program vkey,
deploy `SP1PQVerifier(sp1VerifierGateway, programVKey)` and pass it to `NoxiumVault` instead of `MockPQVerifier`.
Check that an SP1 verifier gateway exists on Robinhood Chain first; if not, deploy SP1's Groth16 verifier yourself.
