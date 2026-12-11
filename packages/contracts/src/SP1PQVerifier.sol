// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPQVerifier} from "./interfaces/IPQVerifier.sol";

/// @notice Minimal interface of Succinct's SP1 verifier gateway.
interface ISP1Verifier {
    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view;
}

/// @title SP1PQVerifier
/// @notice IPQVerifier backed by an SP1 zkVM proof that the PQ signature verifies
///         (see packages/zk-verifier/program). Public values are
///         abi.encode(uint8 scheme, bytes32 keyCommitment, bytes32 digest).
contract SP1PQVerifier is IPQVerifier {
    ISP1Verifier public immutable sp1;
    bytes32 public immutable programVKey;

    constructor(ISP1Verifier _sp1, bytes32 _programVKey) {
        sp1 = _sp1;
        programVKey = _programVKey;
    }

    function verify(uint8 scheme, bytes32 keyCommitment, bytes32 digest, bytes calldata proof)
        external
        view
        returns (bool)
    {
        try sp1.verifyProof(programVKey, abi.encode(scheme, keyCommitment, digest), proof) {
            return true;
        } catch {
            return false;
        }
    }
}
