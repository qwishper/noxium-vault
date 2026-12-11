// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {NoxiumVault} from "../src/NoxiumVault.sol";
import {MockPQVerifier} from "../src/mocks/MockPQVerifier.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract NoxiumVaultTest is Test {
    NoxiumVault vault;
    MockPQVerifier verifier;
    MockUSDG usdg;

    bytes32 constant MLDSA = keccak256("mldsa-pk");
    bytes32 constant SLHDSA = keccak256("slhdsa-pk");
    bytes32 constant DURESS = keccak256("duress-pk");
    address cold = makeAddr("cold");
    address agent = makeAddr("agent");
    address guardian = makeAddr("guardian");
    address merchant = makeAddr("x402-merchant");
    address attacker = makeAddr("attacker");

    uint128 constant USD = 1e6;
    bytes constant NOPROOF = "";

    function setUp() public {
        vm.warp(1_800_000_000);
        verifier = new MockPQVerifier();
        usdg = new MockUSDG();
        vault = new NoxiumVault(IPQVerifier(address(verifier)), IERC20(address(usdg)), MLDSA, SLHDSA, DURESS, cold, 0);
        usdg.mint(address(vault), 1_000 * USD);
        vm.deal(address(vault), 5 ether);
    }

    // ---------------------------------------------------------------- helpers
    function _sign(uint8 scheme, bytes32 key, bytes32 act, bytes memory params) internal {
        verifier.approve(scheme, key, vault.computeDigest(act, params));
    }

    function _addAgent(uint128 cap, bool restrict, address[] memory rcpts) internal {
        _sign(0, MLDSA, vault.ACT_ADD_AGENT(), abi.encode(agent, cap, restrict, rcpts));
        vault.addAgent(agent, cap, restrict, rcpts, NOPROOF);
        vm.warp(block.timestamp + vault.WITHDRAW_DELAY()); // agents activate after the timelock
    }

    function _addGuardian() internal {
        _sign(0, MLDSA, vault.ACT_SET_GUARDIAN(), abi.encode(guardian, true));
        vault.setGuardian(guardian, true, NOPROOF);
    }

    function _order() internal view returns (NoxiumVault.EvacuationOrder memory o) {
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdg);
        o = NoxiumVault.EvacuationOrder(cold, tokens, true, vault.policyVersion(), bytes32("salt"));
    }

    function _arm(NoxiumVault.EvacuationOrder memory o) internal {
        bytes32 h = vault.evacuationOrderHash(o);
        _sign(0, MLDSA, vault.ACT_ARM_EVACUATION(), abi.encode(h));
        vault.armEvacuation(o, NOPROOF);
    }

    // ---------------------------------------------------------------- PQ auth
    function test_RevertWhen_NoValidPQProof() public {
        address[] memory r;
        vm.expectRevert(NoxiumVault.InvalidPQProof.selector);
        vault.addAgent(agent, 10 * USD, false, r, NOPROOF);
    }

    function test_ProofIsSingleUse_NonceBumps() public {
        address[] memory r;
        _addAgent(10 * USD, false, r);
        assertEq(vault.actionNonce(), 1);
        // the same approval cannot be replayed: digest now includes nonce 1
        vm.expectRevert(NoxiumVault.InvalidPQProof.selector);
        vault.addAgent(agent, 10 * USD, false, r, NOPROOF);
    }

    function test_RevertWhen_WrongSchemeUsedForAction() public {
        // signing withdraw with the SLH-DSA key must not work (needs ML-DSA)
        bytes memory p = abi.encode(address(usdg), attacker, 1 * USD);
        verifier.approve(1, SLHDSA, vault.computeDigest(vault.ACT_WITHDRAW(), p));
        vm.expectRevert(NoxiumVault.InvalidPQProof.selector);
        vault.withdraw(address(usdg), attacker, 1 * USD, NOPROOF);
    }

    function test_Withdraw() public {
        bytes memory p = abi.encode(address(usdg), merchant, 100 * USD);
        _sign(0, MLDSA, vault.ACT_WITHDRAW(), p);
        vault.withdraw(address(usdg), merchant, 100 * USD, NOPROOF);
        assertEq(usdg.balanceOf(merchant), 0); // queued: not the cold address
        vm.warp(block.timestamp + vault.WITHDRAW_DELAY());
        vault.executeWithdrawal(0);
        assertEq(usdg.balanceOf(merchant), 100 * USD);
    }

    // ---------------------------------------------------------------- MCP agent caps
    function test_AgentPayWithinDailyCap() public {
        address[] memory r;
        _addAgent(10 * USD, false, r);
        vm.prank(agent);
        vault.agentPay(merchant, 6 * USD, "x402:research-api");
        assertEq(usdg.balanceOf(merchant), 6 * USD);
        assertEq(vault.remainingAllowance(agent), 4 * USD);
    }

    function test_RevertWhen_AgentExceedsDailyCap() public {
        address[] memory r;
        _addAgent(10 * USD, false, r);
        vm.startPrank(agent);
        vault.agentPay(merchant, 6 * USD, "");
        vm.expectRevert(abi.encodeWithSelector(NoxiumVault.CapExceeded.selector, 4 * USD));
        vault.agentPay(merchant, 5 * USD, "");
        vm.stopPrank();
    }

    function test_AgentCapResetsNextDay() public {
        address[] memory r;
        _addAgent(10 * USD, false, r);
        vm.prank(agent);
        vault.agentPay(merchant, 10 * USD, "");
        vm.warp(block.timestamp + 1 days);
        assertEq(vault.remainingAllowance(agent), 10 * USD);
        vm.prank(agent);
        vault.agentPay(merchant, 10 * USD, "");
        assertEq(usdg.balanceOf(merchant), 20 * USD);
    }

    function test_RevertWhen_AgentPaysNonAllowlistedRecipient() public {
        address[] memory r = new address[](1);
        r[0] = merchant;
        _addAgent(10 * USD, true, r);
        vm.prank(agent);
        vm.expectRevert(NoxiumVault.RecipientNotAllowed.selector);
        vault.agentPay(attacker, 1 * USD, ""); // prompt-injected agent tries to drain to attacker
        vm.prank(agent);
        vault.agentPay(merchant, 1 * USD, "");
    }

    function test_RevertWhen_NonAgentPays() public {
        vm.prank(attacker);
        vm.expectRevert(NoxiumVault.NotAgent.selector);
        vault.agentPay(attacker, 1, "");
    }

    function test_RevokeAgent() public {
        address[] memory r;
        _addAgent(10 * USD, false, r);
        _sign(0, MLDSA, vault.ACT_REVOKE_AGENT(), abi.encode(agent));
        vault.revokeAgent(agent, NOPROOF);
        vm.prank(agent);
        vm.expectRevert(NoxiumVault.NotAgent.selector);
        vault.agentPay(merchant, 1, "");
    }

    // ---------------------------------------------------------------- evacuation
    function test_GuardianEvacuatesEverythingToCold() public {
        _addGuardian();
        NoxiumVault.EvacuationOrder memory o = _order();
        _arm(o);

        vm.prank(guardian);
        vault.triggerEvacuation(o);

        assertEq(usdg.balanceOf(cold), 1_000 * USD);
        assertEq(cold.balance, 5 ether);
        assertEq(usdg.balanceOf(address(vault)), 0);
        assertTrue(vault.lockedDown());
    }

    function test_RevertWhen_EvacuationNotArmed() public {
        _addGuardian();
        NoxiumVault.EvacuationOrder memory o = _order();
        vm.prank(guardian);
        vm.expectRevert(NoxiumVault.EvacuationNotArmed.selector);
        vault.triggerEvacuation(o);
    }

    function test_RevertWhen_EvacuationToNonColdAddress() public {
        NoxiumVault.EvacuationOrder memory o = _order();
        o.coldAddress = attacker;
        vm.expectRevert(NoxiumVault.BadOrder.selector);
        vault.armEvacuation(o, NOPROOF);
    }

    function test_RevertWhen_NonGuardianTriggers() public {
        NoxiumVault.EvacuationOrder memory o = _order();
        _arm(o);
        vm.prank(attacker);
        vm.expectRevert(NoxiumVault.NotGuardian.selector);
        vault.triggerEvacuation(o);
    }

    function test_KeyRotationInvalidatesArmedEvacuation() public {
        _addGuardian();
        NoxiumVault.EvacuationOrder memory o = _order();
        _arm(o);

        address newCold = makeAddr("newCold");
        bytes memory p = abi.encode(keccak256("mldsa2"), keccak256("slh2"), keccak256("dur2"), newCold);
        _sign(1, SLHDSA, vault.ACT_ROTATE_KEYS(), p);
        vault.rotateKeys(keccak256("mldsa2"), keccak256("slh2"), keccak256("dur2"), newCold, NOPROOF);
        assertEq(vault.policyVersion(), 2);
        assertFalse(vault.guardians(guardian)); // rotation revokes guardians (audit M-3)

        // re-enable the guardian under the new master key: the old order is still dead
        _sign(0, keccak256("mldsa2"), vault.ACT_SET_GUARDIAN(), abi.encode(guardian, true));
        vault.setGuardian(guardian, true, NOPROOF);
        vm.prank(guardian);
        vm.expectRevert(NoxiumVault.BadOrder.selector);
        vault.triggerEvacuation(o);
    }

    // ---------------------------------------------------------------- key rotation
    function test_RevertWhen_RotateWithMLDSAKey() public {
        bytes32 a = keccak256("a");
        bytes32 b = keccak256("b");
        bytes32 c = keccak256("c");
        bytes memory p = abi.encode(a, b, c, attacker);
        verifier.approve(0, MLDSA, vault.computeDigest(vault.ACT_ROTATE_KEYS(), p));
        vm.expectRevert(NoxiumVault.InvalidPQProof.selector);
        vault.rotateKeys(a, b, c, attacker, NOPROOF);
    }

    function test_OldMLDSAKeyDeadAfterRotation() public {
        bytes32 newM = keccak256("mldsa2");
        bytes memory p = abi.encode(newM, SLHDSA, DURESS, cold);
        _sign(1, SLHDSA, vault.ACT_ROTATE_KEYS(), p);
        vault.rotateKeys(newM, SLHDSA, DURESS, cold, NOPROOF);

        bytes memory w = abi.encode(address(usdg), attacker, 1 * USD);
        verifier.approve(0, MLDSA, vault.computeDigest(vault.ACT_WITHDRAW(), w)); // old key
        vm.expectRevert(NoxiumVault.InvalidPQProof.selector);
        vault.withdraw(address(usdg), attacker, 1 * USD, NOPROOF);
    }

    // ---------------------------------------------------------------- duress & lockdown
    function test_DuressCanaryLocksVault() public {
        address[] memory r;
        _addAgent(10 * USD, false, r);
        verifier.approve(0, DURESS, vault.duressDigest()); // pre-signed offline
        vm.prank(attacker); // anyone can relay the canary
        vault.duressLockdown(NOPROOF);
        assertTrue(vault.lockedDown());

        vm.prank(agent);
        vm.expectRevert(NoxiumVault.VaultLockedDown.selector);
        vault.agentPay(merchant, 1, "");

        bytes memory w = abi.encode(address(usdg), attacker, 1 * USD);
        _sign(0, MLDSA, vault.ACT_WITHDRAW(), w);
        vm.expectRevert(NoxiumVault.VaultLockedDown.selector);
        vault.withdraw(address(usdg), attacker, 1 * USD, NOPROOF);
    }

    function test_EvacuationStillWorksDuringLockdown() public {
        _addGuardian();
        NoxiumVault.EvacuationOrder memory o = _order();
        _arm(o);
        vm.prank(guardian);
        vault.guardianLockdown();
        vm.prank(guardian);
        vault.triggerEvacuation(o);
        assertEq(usdg.balanceOf(cold), 1_000 * USD);
    }

    function test_UnlockRequiresSLHDSAAndKillsOldCanary() public {
        verifier.approve(0, DURESS, vault.duressDigest());
        vault.duressLockdown(NOPROOF);

        _sign(1, SLHDSA, vault.ACT_UNLOCK(), "");
        vault.unlock(NOPROOF);
        assertFalse(vault.lockedDown());
        assertEq(vault.lockdownEpoch(), 1);

        // replaying the old canary no longer works
        vm.expectRevert(NoxiumVault.InvalidPQProof.selector);
        vault.duressLockdown(NOPROOF);
    }

    function test_RevertWhen_NonGuardianLocksDown() public {
        vm.prank(attacker);
        vm.expectRevert(NoxiumVault.NotGuardian.selector);
        vault.guardianLockdown();
    }

    // ---------------------------------------------------------------- fuzz
    function testFuzz_AgentNeverExceedsCap(uint128 cap, uint256[5] memory amounts) public {
        cap = uint128(bound(cap, 1, 500 * USD));
        address[] memory r;
        _addAgent(cap, false, r);
        uint256 spent;
        for (uint256 i; i < amounts.length; ++i) {
            uint256 amt = bound(amounts[i], 0, 600 * USD);
            vm.prank(agent);
            try vault.agentPay(merchant, amt, "") {
                spent += amt;
            } catch {}
        }
        assertLe(spent, cap);
        assertEq(usdg.balanceOf(merchant), spent);
    }
}

contract NoxiumVaultSchemeTest is Test {
    function test_RejectsUnknownMasterScheme() public {
        MockPQVerifier v = new MockPQVerifier();
        MockUSDG u = new MockUSDG();
        vm.expectRevert(NoxiumVault.UnknownScheme.selector);
        new NoxiumVault(IPQVerifier(address(v)), IERC20(address(u)), bytes32(uint256(1)), bytes32(uint256(2)), bytes32(uint256(3)), address(0xC01D), 2);
    }
}
