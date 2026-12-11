// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPQVerifier} from "../interfaces/IPQVerifier.sol";
import {SlhDsaSha2_128s} from "./SlhDsaSha2_128s.sol";

/// @title SlhDsaPQVerifier
/// @notice IPQVerifier that checks SLH-DSA-SHA2-128s signatures fully on-chain (no prover, no relayer trust).
///         `proof` = publicKey (32 bytes: PK.seed || PK.root) || signature (7856 bytes).
///         The signed message is the 32-byte digest with FIPS 205 context "noxium/v1".
///         Only scheme 1 (SLH-DSA-128s) is accepted; anything else returns false.
contract SlhDsaPQVerifier is IPQVerifier {
    uint8 public constant SCHEME_SLH_DSA_128S = 1;
    bytes public constant CONTEXT = "noxium/v1";

    function verify(uint8 scheme, bytes32 keyCommitment, bytes32 digest, bytes calldata proof)
        external
        view
        returns (bool)
    {
        if (scheme != SCHEME_SLH_DSA_128S) return false;
        if (proof.length != SlhDsaSha2_128s.PK_LEN + SlhDsaSha2_128s.SIG_LEN) return false;
        bytes calldata pk = proof[:SlhDsaSha2_128s.PK_LEN];
        if (keccak256(pk) != keyCommitment) return false;
        return SlhDsaSha2_128s.verify(pk, CONTEXT, abi.encodePacked(digest), proof[SlhDsaSha2_128s.PK_LEN:]);
    }
}
