// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IPQVerifier
/// @notice Pluggable post-quantum signature verifier.
///         Implementations:
///          - MockPQVerifier       (local tests only, NEVER deploy on mainnet)
///          - SP1 / RISC Zero adapter (Groth16 proof that an ML-DSA-65 / SLH-DSA-128s
///            signature over `digest` verifies under the key committed by `keyCommitment`)
///          - Stylus native verifier (if the target chain enables Stylus)
interface IPQVerifier {
    /// @param scheme        0 = ML-DSA-65 (FIPS 204), 1 = SLH-DSA-128s (FIPS 205)
    /// @param keyCommitment keccak256 of the raw PQ public key
    /// @param digest        32-byte message digest that was signed offline
    /// @param proof         scheme/implementation specific proof bytes
    function verify(uint8 scheme, bytes32 keyCommitment, bytes32 digest, bytes calldata proof)
        external
        view
        returns (bool);
}
