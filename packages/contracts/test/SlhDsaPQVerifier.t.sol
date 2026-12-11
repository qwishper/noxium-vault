// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {SlhDsaPQVerifier} from "../src/verifiers/SlhDsaPQVerifier.sol";

contract SlhDsaPQVerifierTest is Test {
    SlhDsaPQVerifier v;
    string json;
    uint256 count;

    function setUp() public {
        v = new SlhDsaPQVerifier();
        json = vm.readFile("test/vectors/slh.json");
        count = vm.parseJsonUint(json, ".count");
    }

    function _case(uint256 i) internal view returns (bytes memory pk, bytes32 c, bytes32 d, bytes memory sig) {
        string memory p = string.concat(".cases[", vm.toString(i), "]");
        pk = vm.parseJsonBytes(json, string.concat(p, ".publicKey"));
        c = vm.parseJsonBytes32(json, string.concat(p, ".keyCommitment"));
        d = vm.parseJsonBytes32(json, string.concat(p, ".digest"));
        sig = vm.parseJsonBytes(json, string.concat(p, ".signature"));
    }

    function test_validVectors() public view {
        assertGe(count, 6);
        for (uint256 i; i < count; ++i) {
            (bytes memory pk, bytes32 c, bytes32 d, bytes memory sig) = _case(i);
            assertTrue(v.verify(1, c, d, bytes.concat(pk, sig)), string.concat("vector ", vm.toString(i)));
        }
    }

    /// Signed by the TypeScript CLI key derivation and also verified by the Rust fips205 crate.
    function test_crossCheckedVector() public view {
        string memory j = vm.readFile("../zk-verifier/core/tests/vectors.json");
        bytes memory pk = vm.parseJsonBytes(j, ".slhdsa.publicKey");
        bytes memory sig = vm.parseJsonBytes(j, ".slhdsa.signature");
        bytes32 c = vm.parseJsonBytes32(j, ".slhdsa.keyCommitment");
        bytes32 d = vm.parseJsonBytes32(j, ".slhdsa.digest");
        assertTrue(v.verify(1, c, d, bytes.concat(pk, sig)));
    }

    function test_gas() public {
        (bytes memory pk, bytes32 c, bytes32 d, bytes memory sig) = _case(0);
        bytes memory proof = bytes.concat(pk, sig);
        uint256 g = gasleft();
        bool ok = v.verify(1, c, d, proof);
        emit log_named_uint("verify gas", g - gasleft());
        assertTrue(ok);
    }

    function test_rejectsOtherDigest() public view {
        (bytes memory pk, bytes32 c, bytes32 d, bytes memory sig) = _case(1);
        assertFalse(v.verify(1, c, d ^ bytes32(uint256(1)), bytes.concat(pk, sig)));
    }

    function test_rejectsDigestSignedForAnotherVector() public view {
        (bytes memory pk, bytes32 c,, bytes memory sig) = _case(2);
        (,, bytes32 d3,) = _case(3);
        assertFalse(v.verify(1, c, d3, bytes.concat(pk, sig)));
    }

    function test_rejectsWrongCommitment() public view {
        (bytes memory pk,, bytes32 d, bytes memory sig) = _case(0);
        (, bytes32 c1,,) = _case(1);
        assertFalse(v.verify(1, c1, d, bytes.concat(pk, sig)));
    }

    function test_rejectsOtherKeysSignature() public view {
        (bytes memory pk0, bytes32 c0, bytes32 d0,) = _case(0);
        (,,, bytes memory sig1) = _case(1);
        assertFalse(v.verify(1, c0, d0, bytes.concat(pk0, sig1)));
    }

    function test_rejectsWrongScheme() public view {
        (bytes memory pk, bytes32 c, bytes32 d, bytes memory sig) = _case(0);
        assertFalse(v.verify(0, c, d, bytes.concat(pk, sig)));
        assertFalse(v.verify(2, c, d, bytes.concat(pk, sig)));
    }

    function test_rejectsBadLengths() public view {
        (bytes memory pk, bytes32 c, bytes32 d, bytes memory sig) = _case(0);
        bytes memory proof = bytes.concat(pk, sig);
        assertFalse(v.verify(1, c, d, bytes.concat(proof, hex"00")));
        bytes memory short = new bytes(proof.length - 1);
        for (uint256 i; i < short.length; ++i) short[i] = proof[i];
        assertFalse(v.verify(1, c, d, short));
        assertFalse(v.verify(1, c, d, ""));
    }

    /// Flip one bit in each region of the signature: R, FORS secret, FORS auth path,
    /// first/last WOTS chain of layer 0, XMSS auth path, and the top layer.
    function test_rejectsEveryTamperedRegion() public view {
        (bytes memory pk, bytes32 c, bytes32 d, bytes memory sig) = _case(4);
        uint256[9] memory at = [uint256(0), 16, 16 + 16 + 5, 16 + 2912 - 1, 16 + 2912, 16 + 2912 + 34 * 16, 16 + 2912 + 35 * 16 + 3, 7856 - 700, 7856 - 1];
        for (uint256 i; i < at.length; ++i) {
            bytes memory s = bytes.concat(sig);
            s[at[i]] = bytes1(uint8(s[at[i]]) ^ 0x01);
            assertFalse(v.verify(1, c, d, bytes.concat(pk, s)), string.concat("offset ", vm.toString(at[i])));
        }
    }

    function test_rejectsTamperedPublicKey() public view {
        (bytes memory pk,, bytes32 d, bytes memory sig) = _case(5);
        pk[31] = bytes1(uint8(pk[31]) ^ 0x80); // PK.root
        assertFalse(v.verify(1, keccak256(pk), d, bytes.concat(pk, sig)));
        (bytes memory pk2,,,) = _case(5);
        pk2[0] = bytes1(uint8(pk2[0]) ^ 0x01); // PK.seed
        assertFalse(v.verify(1, keccak256(pk2), d, bytes.concat(pk2, sig)));
    }

    function testFuzz_randomGarbageNeverVerifies(bytes32 c, bytes32 d, uint256 seed) public view {
        bytes memory proof = new bytes(32 + 7856);
        for (uint256 i; i < proof.length; i += 32) {
            bytes32 w = keccak256(abi.encode(seed, i));
            assembly {
                mstore(add(add(proof, 32), i), w)
            }
        }
        bytes memory pk = new bytes(32);
        for (uint256 i; i < 32; ++i) pk[i] = proof[i];
        assertFalse(v.verify(1, keccak256(pk), d, proof));
        assertFalse(v.verify(1, c, d, proof));
    }
}
