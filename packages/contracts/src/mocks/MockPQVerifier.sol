// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPQVerifier} from "../interfaces/IPQVerifier.sol";

/// @notice INSECURE test double. Anyone may approve any (scheme, key, digest) tuple.
///         Stands in for the zkVM verifier until packages/zk-verifier is wired in.
contract MockPQVerifier is IPQVerifier {
    mapping(bytes32 => bool) public approved;

    function approve(uint8 scheme, bytes32 keyCommitment, bytes32 digest) external {
        approved[keccak256(abi.encode(scheme, keyCommitment, digest))] = true;
    }

    function verify(uint8 scheme, bytes32 keyCommitment, bytes32 digest, bytes calldata)
        external
        view
        returns (bool)
    {
        return approved[keccak256(abi.encode(scheme, keyCommitment, digest))];
    }
}
