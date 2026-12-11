// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {NoxiumVault} from "../src/NoxiumVault.sol";
import {MockPQVerifier} from "../src/mocks/MockPQVerifier.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract FreezableUSDG is MockUSDG {
    bool public frozen;

    function freeze() external {
        frozen = true;
    }

    function _update(address from, address to, uint256 v) internal override {
        require(!frozen, "frozen");
        super._update(from, to, v);
    }
}

contract RejectsEth {
    receive() external payable {
        revert("no eth");
    }
}

/// Regression tests for the pre-mainnet internal audit (see AUDIT.md).
contract AuditFixesTest is Test {
    NoxiumVault vault;
    MockPQVerifier verifier;
    FreezableUSDG usdg;
    bytes32 constant M = keccak256("master");
    bytes32 constant R = keccak256("recovery");
    bytes32 constant D = keccak256("duress");
    address cold = makeAddr("cold");
    address agent = makeAddr("agent");
    address guardian = makeAddr("guardian");
    address merchant = makeAddr("merchant");
    address attacker = makeAddr("attacker");
    bytes constant P = "";

    function setUp() public {
        vm.warp(1_800_000_000);
        verifier = new MockPQVerifier();
        usdg = new FreezableUSDG();
        vault = new NoxiumVault(IPQVerifier(address(verifier)), IERC20(address(usdg)), M, R, D, cold, 0);
        usdg.mint(address(vault), 1_000e6);
        vm.deal(address(vault), 1 ether);
    }

    function _ok(uint8 scheme, bytes32 key, bytes32 act, bytes memory params) internal {
        verifier.approve(scheme, key, vault.computeDigest(act, params));
    }

    function _guardian(bytes32 masterKey) internal {
        _ok(0, masterKey, vault.ACT_SET_GUARDIAN(), abi.encode(guardian, true));
        vault.setGuardian(guardian, true, P);
    }

    function _addAgent(uint128 cap, address[] memory r) internal {
        _ok(0, M, vault.ACT_ADD_AGENT(), abi.encode(agent, cap, r.length > 0, r));
        vault.addAgent(agent, cap, r.length > 0, r, P);
        vm.warp(block.timestamp + vault.WITHDRAW_DELAY());
    }

    function _order(address[] memory tokens) internal view returns (NoxiumVault.EvacuationOrder memory) {
        return NoxiumVault.EvacuationOrder(cold, tokens, true, vault.policyVersion(), bytes32("s"));
    }

    function _armAndLock(NoxiumVault.EvacuationOrder memory o) internal {
        _ok(0, M, vault.ACT_ARM_EVACUATION(), abi.encode(vault.evacuationOrderHash(o)));
        vault.armEvacuation(o, P);
    }

    // H-1: a stolen master key cannot burn the recovery nonce or disable guardians during lockdown
    function test_H1_masterCannotBlockRecovery() public {
        _guardian(M);
        vm.prank(guardian);
        vault.guardianLockdown();

        // recovery signs UNLOCK for the current recovery nonce
        bytes32 unlockDigest = vault.computeDigest(vault.ACT_UNLOCK(), "");
        // attacker with the master key burns master nonces while locked
        for (uint256 i; i < 3; ++i) {
            _ok(0, M, vault.ACT_REVOKE_AGENT(), abi.encode(address(uint160(i + 1))));
            vault.revokeAgent(address(uint160(i + 1)), P);
        }
        assertEq(vault.actionNonce(), 4); // 1 setGuardian + 3 burns
        // and cannot switch off the guardian or arm a new order while locked
        _ok(0, M, vault.ACT_SET_GUARDIAN(), abi.encode(guardian, false));
        vm.expectRevert(NoxiumVault.VaultLockedDown.selector);
        vault.setGuardian(guardian, false, P);
        address[] memory none;
        NoxiumVault.EvacuationOrder memory o = _order(none);
        _ok(0, M, vault.ACT_ARM_EVACUATION(), abi.encode(vault.evacuationOrderHash(o)));
        vm.expectRevert(NoxiumVault.VaultLockedDown.selector);
        vault.armEvacuation(o, P);

        // the recovery signature made before the attack still works
        verifier.approve(1, R, unlockDigest);
        vault.unlock(P);
        assertFalse(vault.lockedDown());
        assertEq(vault.recoveryNonce(), 1);
    }

    // M-1: a frozen token or an ETH-rejecting cold address does not cancel the rest of the evacuation
    function test_M1_frozenTokenDoesNotBlockEvacuation() public {
        MockUSDG other = new MockUSDG();
        other.mint(address(vault), 7e6);
        address[] memory t = new address[](3);
        t[0] = address(usdg);
        t[1] = address(0xdead); // no code
        t[2] = address(other);
        NoxiumVault.EvacuationOrder memory o = _order(t);
        _guardian(M);
        _armAndLock(o);
        usdg.freeze();

        vm.prank(guardian);
        vault.triggerEvacuation(o);
        assertTrue(vault.lockedDown());
        assertEq(other.balanceOf(cold), 7e6);
        assertEq(cold.balance, 1 ether);
        assertEq(usdg.balanceOf(address(vault)), 1_000e6); // stuck in frozen token, but nothing else is
    }

    function test_M1_coldRejectingEthStillSweepsTokens() public {
        RejectsEth c = new RejectsEth();
        NoxiumVault v = new NoxiumVault(IPQVerifier(address(verifier)), IERC20(address(usdg)), M, R, D, address(c), 0);
        usdg.mint(address(v), 5e6);
        vm.deal(address(v), 1 ether);
        address[] memory t = new address[](1);
        t[0] = address(usdg);
        NoxiumVault.EvacuationOrder memory o = NoxiumVault.EvacuationOrder(address(c), t, true, 1, bytes32("s"));
        verifier.approve(0, M, v.computeDigest(v.ACT_SET_GUARDIAN(), abi.encode(guardian, true)));
        v.setGuardian(guardian, true, P);
        verifier.approve(0, M, v.computeDigest(v.ACT_ARM_EVACUATION(), abi.encode(v.evacuationOrderHash(o))));
        v.armEvacuation(o, P);
        vm.prank(guardian);
        v.triggerEvacuation(o);
        assertEq(usdg.balanceOf(address(c)), 5e6);
        assertEq(address(v).balance, 1 ether);
        assertTrue(v.lockedDown());
    }

    // M-2: re-adding an agent drops its old allowlist and keeps outstanding spend
    function test_M2_reAddClearsAllowlist() public {
        address[] memory r = new address[](1);
        r[0] = attacker;
        _addAgent(100e6, r);
        vm.prank(agent);
        vault.agentPay(attacker, 100e6, bytes32(0));

        _ok(0, M, vault.ACT_REVOKE_AGENT(), abi.encode(agent));
        vault.revokeAgent(agent, P);
        r[0] = merchant;
        _addAgent(100e6, r);

        assertFalse(vault.agentRecipientAllowed(agent, attacker));
        vm.prank(agent);
        vm.expectRevert(NoxiumVault.RecipientNotAllowed.selector);
        vault.agentPay(attacker, 1, bytes32(0));
        vm.prank(agent);
        vault.agentPay(merchant, 1e6, bytes32(0));
    }

    // Timelock bypass: a stolen master key adding itself as an unlimited agent must wait 24h too
    function test_Timelock_newAgentWaits24h() public {
        address[] memory none;
        _ok(0, M, vault.ACT_ADD_AGENT(), abi.encode(attacker, type(uint128).max, false, none));
        vault.addAgent(attacker, type(uint128).max, false, none, P);
        assertEq(vault.remainingAllowance(attacker), 0);
        uint64 from = uint64(block.timestamp + 24 hours);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(NoxiumVault.AgentNotActiveYet.selector, from));
        vault.agentPay(attacker, 1_000e6, bytes32(0));
        // the owner sees the AgentAdded alert and locks down + rotates within the day
        _guardian(M);
        vm.prank(guardian);
        vault.guardianLockdown();
        bytes32 m2 = keccak256("m2");
        _ok(1, R, vault.ACT_ROTATE_KEYS(), abi.encode(m2, R, D, cold));
        vault.rotateKeys(m2, R, D, cold, P);
        _ok(1, R, vault.ACT_UNLOCK(), "");
        vault.unlock(P);
        vm.warp(block.timestamp + 2 days);
        vm.prank(attacker);
        vm.expectRevert(NoxiumVault.NotAgent.selector);
        vault.agentPay(attacker, 1, bytes32(0));
        assertEq(usdg.balanceOf(attacker), 0);
    }

    function test_Timelock_changingAnAgentAlsoWaits() public {
        address[] memory none;
        _addAgent(10e6, none);
        _ok(0, M, vault.ACT_ADD_AGENT(), abi.encode(agent, uint128(1_000e6), false, none));
        vault.addAgent(agent, 1_000e6, false, none, P);
        vm.prank(agent);
        vm.expectRevert();
        vault.agentPay(merchant, 1, bytes32(0));
    }

    // M-3: rotateKeys revokes every agent and guardian added under the old keys
    function test_M3_rotationRevokesAgentsAndGuardians() public {
        address[] memory none;
        _addAgent(type(uint128).max, none);
        _guardian(M);
        bytes32 m2 = keccak256("m2");
        bytes memory p = abi.encode(m2, keccak256("r2"), keccak256("d2"), cold);
        _ok(1, R, vault.ACT_ROTATE_KEYS(), p);
        vault.rotateKeys(m2, keccak256("r2"), keccak256("d2"), cold, P);

        assertFalse(vault.guardians(guardian));
        assertEq(vault.remainingAllowance(agent), 0);
        vm.prank(agent);
        vm.expectRevert(NoxiumVault.NotAgent.selector);
        vault.agentPay(merchant, 1, bytes32(0));
        vm.prank(guardian);
        vm.expectRevert(NoxiumVault.NotGuardian.selector);
        vault.guardianLockdown();
    }

    // L-1: an armed order dies on unlock
    function test_L1_orderCannotBeRefiredAfterUnlock() public {
        address[] memory t = new address[](1);
        t[0] = address(usdg);
        NoxiumVault.EvacuationOrder memory o = _order(t);
        _guardian(M);
        _armAndLock(o);
        vm.prank(guardian);
        vault.triggerEvacuation(o);
        vm.prank(guardian);
        vault.triggerEvacuation(o); // retry while still locked is allowed
        _ok(1, R, vault.ACT_UNLOCK(), "");
        vault.unlock(P);
        assertFalse(vault.armedEvacuations(vault.evacuationOrderHash(o)));
        vm.prank(guardian);
        vm.expectRevert(NoxiumVault.EvacuationNotArmed.selector);
        vault.triggerEvacuation(o);
    }

    // L-2: token bucket, no 2x burst across midnight
    function test_L2_noMidnightDoubleSpend() public {
        address[] memory none;
        _addAgent(100e6, none);
        vm.warp((block.timestamp / 1 days + 1) * 1 days - 1); // 23:59:59 UTC
        vm.prank(agent);
        vault.agentPay(merchant, 100e6, bytes32(0));
        vm.warp(block.timestamp + 2);
        vm.prank(agent);
        vm.expectRevert();
        vault.agentPay(merchant, 10e6, bytes32(0));
        vm.warp(block.timestamp + 12 hours);
        assertApproxEqAbs(vault.remainingAllowance(agent), 50e6, 1e4);
        vm.warp(block.timestamp + 12 hours);
        assertEq(vault.remainingAllowance(agent), 100e6);
    }

    // L-3: zero or duplicate key commitments are refused
    function test_L3_badKeysRefused() public {
        vm.expectRevert(NoxiumVault.BadKeys.selector);
        new NoxiumVault(IPQVerifier(address(verifier)), IERC20(address(usdg)), M, M, D, cold, 0);
        vm.expectRevert(NoxiumVault.BadKeys.selector);
        vault.rotateKeys(M, bytes32(0), D, cold, P);
    }

    // L-5: unlock only while locked
    function test_L5_unlockRequiresLockdown() public {
        _ok(1, R, vault.ACT_UNLOCK(), "");
        vm.expectRevert(NoxiumVault.NotLockedDown.selector);
        vault.unlock(P);
    }
    // ---------------------------------------------------------------- withdraw timelock (residual risk 1)
    function _withdraw(address to, uint256 amount) internal {
        _ok(0, M, vault.ACT_WITHDRAW(), abi.encode(address(usdg), to, amount));
        vault.withdraw(address(usdg), to, amount, P);
    }

    function test_Timelock_coldIsImmediate() public {
        _withdraw(cold, 400e6);
        assertEq(usdg.balanceOf(cold), 400e6);
        assertEq(vault.nextWithdrawalId(), 0);
    }

    function test_Timelock_otherAddressWaits24h() public {
        _withdraw(attacker, 900e6);
        assertEq(usdg.balanceOf(attacker), 0);
        vm.expectRevert(abi.encodeWithSelector(NoxiumVault.WithdrawalNotReady.selector, uint64(block.timestamp + 24 hours)));
        vault.executeWithdrawal(0);
        vm.warp(block.timestamp + 24 hours - 1);
        vm.expectRevert();
        vault.executeWithdrawal(0);
        vm.warp(block.timestamp + 1);
        vm.prank(merchant); // anyone may execute
        vault.executeWithdrawal(0);
        assertEq(usdg.balanceOf(attacker), 900e6);
        vm.expectRevert(NoxiumVault.NoSuchWithdrawal.selector); // only once
        vault.executeWithdrawal(0);
    }

    function test_Timelock_lockdownThenUnlockCancels() public {
        _withdraw(attacker, 900e6);
        _guardian(M);
        vm.prank(guardian);
        vault.guardianLockdown();
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(NoxiumVault.VaultLockedDown.selector);
        vault.executeWithdrawal(0);
        _ok(1, R, vault.ACT_UNLOCK(), "");
        vault.unlock(P);
        vm.expectRevert(NoxiumVault.WithdrawalCancelled.selector);
        vault.executeWithdrawal(0);
        assertEq(usdg.balanceOf(attacker), 0);
    }

    function test_Timelock_rotationCancels() public {
        _withdraw(attacker, 900e6);
        bytes32 m2 = keccak256("m2");
        _ok(1, R, vault.ACT_ROTATE_KEYS(), abi.encode(m2, R, D, cold));
        vault.rotateKeys(m2, R, D, cold, P);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(NoxiumVault.WithdrawalCancelled.selector);
        vault.executeWithdrawal(0);
    }

    function test_Timelock_ethToRejectingContractDoesNotBlockQueue() public {
        RejectsEth r = new RejectsEth();
        _ok(0, M, vault.ACT_WITHDRAW(), abi.encode(address(0), address(r), 1 ether));
        vault.withdraw(address(0), address(r), 1 ether, P);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(NoxiumVault.NativeTransferFailed.selector);
        vault.executeWithdrawal(0);
        assertEq(address(vault).balance, 1 ether);
    }
    // ---------------------------------------------------------------- timelock review fixes
    function test_Review1_guardianRemovalWaits24h() public {
        _guardian(M);
        _ok(0, M, vault.ACT_SET_GUARDIAN(), abi.encode(guardian, false));
        vault.setGuardian(guardian, false, P);
        assertTrue(vault.guardians(guardian)); // still on: the owner can still lock down today
        vm.warp(block.timestamp + 24 hours - 1);
        vm.prank(guardian);
        vault.guardianLockdown();
        assertTrue(vault.lockedDown());
    }

    function test_Review1_guardianRemovalTakesEffectAfter24h_andReAddClearsIt() public {
        _guardian(M);
        _ok(0, M, vault.ACT_SET_GUARDIAN(), abi.encode(guardian, false));
        vault.setGuardian(guardian, false, P);
        vm.warp(block.timestamp + 24 hours);
        assertFalse(vault.guardians(guardian));
        _guardian(M);
        vm.warp(block.timestamp + 10 days);
        assertTrue(vault.guardians(guardian));
    }

    function test_Review2_unlockRevokesAgents() public {
        address[] memory none;
        _addAgent(100e6, none);
        _guardian(M);
        vm.prank(guardian);
        vault.guardianLockdown();
        _ok(1, R, vault.ACT_UNLOCK(), "");
        vault.unlock(P);
        assertEq(vault.remainingAllowance(agent), 0);
        vm.prank(agent);
        vm.expectRevert(NoxiumVault.NotAgent.selector);
        vault.agentPay(merchant, 1, bytes32(0));
        _addAgent(100e6, none); // owner re-adds the real agent
        vm.prank(agent);
        vault.agentPay(merchant, 1e6, bytes32(0));
    }

    function test_Review5_masterCanCancelQueuedWithdrawal() public {
        _withdraw(attacker, 900e6);
        _ok(0, M, vault.ACT_CANCEL_WITHDRAWAL(), abi.encode(uint256(0)));
        vault.cancelWithdrawal(0, P);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(NoxiumVault.NoSuchWithdrawal.selector);
        vault.executeWithdrawal(0);
        vm.expectRevert(NoxiumVault.NoSuchWithdrawal.selector);
        vault.cancelWithdrawal(0, P);
    }

    function test_Review6_queuedWithdrawalExpires() public {
        _withdraw(attacker, 900e6);
        vm.warp(block.timestamp + 24 hours + 7 days + 1);
        vm.expectRevert(NoxiumVault.WithdrawalExpired.selector);
        vault.executeWithdrawal(0);
        assertEq(usdg.balanceOf(attacker), 0);
    }
}

/// Used by the API tests: a contract that pretends to be a vault paying a merchant (audit H3).
contract FakePayer {
    event AgentPaid(address indexed agent, address indexed to, uint256 amount, bytes32 memo);

    address public usdg;

    constructor(address _usdg) {
        usdg = _usdg;
    }

    function pay(address to, uint256 amount, bytes32 memo) external {
        emit AgentPaid(msg.sender, to, amount, memo);
    }
}
