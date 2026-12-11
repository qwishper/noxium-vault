// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SP1PQVerifier, ISP1Verifier} from "../src/SP1PQVerifier.sol";
import {NoxiumVault} from "../src/NoxiumVault.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Stand-in for the SP1 gateway: a "proof" is valid iff it equals keccak(vkey, publicValues).
contract MockSP1Verifier is ISP1Verifier {
    error InvalidProof();

    function verifyProof(bytes32 vkey, bytes calldata publicValues, bytes calldata proofBytes) external pure {
        if (keccak256(proofBytes) != keccak256(abi.encodePacked(keccak256(abi.encodePacked(vkey, publicValues))))) {
            revert InvalidProof();
        }
    }
}

contract SP1PQVerifierTest is Test {
    bytes32 constant VKEY = keccak256("noxium-pq-program");
    SP1PQVerifier v;

    function setUp() public {
        v = new SP1PQVerifier(new MockSP1Verifier(), VKEY);
    }

    function _proof(uint8 scheme, bytes32 key, bytes32 digest) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encodePacked(VKEY, abi.encode(scheme, key, digest))));
    }

    function test_AcceptsProofForExactPublicValues() public view {
        assertTrue(v.verify(0, bytes32("k"), bytes32("d"), _proof(0, bytes32("k"), bytes32("d"))));
    }

    function test_RejectsProofBoundToOtherDigestKeyOrScheme() public view {
        bytes memory p = _proof(0, bytes32("k"), bytes32("d"));
        assertFalse(v.verify(0, bytes32("k"), bytes32("other"), p));
        assertFalse(v.verify(0, bytes32("other"), bytes32("d"), p));
        assertFalse(v.verify(1, bytes32("k"), bytes32("d"), p));
        assertFalse(v.verify(0, bytes32("k"), bytes32("d"), hex"1234"));
    }

    function test_VaultWorksWithSP1Verifier() public {
        MockUSDG usdg = new MockUSDG();
        address cold = makeAddr("cold");
        address agent = makeAddr("agent");
        bytes32 mk = keccak256("mldsa");
        NoxiumVault vault = new NoxiumVault(IPQVerifier(address(v)), IERC20(address(usdg)), mk, keccak256("slh"), keccak256("dur"), cold, 0);
        usdg.mint(address(vault), 100e6);

        address[] memory r;
        bytes32 digest = vault.computeDigest(vault.ACT_ADD_AGENT(), abi.encode(agent, uint128(5e6), false, r));
        vault.addAgent(agent, 5e6, false, r, _proof(0, mk, digest));
        vm.warp(block.timestamp + vault.WITHDRAW_DELAY());

        vm.prank(agent);
        vault.agentPay(cold, 5e6, "");
        assertEq(usdg.balanceOf(cold), 5e6);

        vm.expectRevert(NoxiumVault.InvalidPQProof.selector);
        vault.addAgent(agent, 5e6, false, r, _proof(0, mk, digest)); // nonce moved on: proof is stale
    }
}
