// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPQVerifier} from "./interfaces/IPQVerifier.sol";

/// @title NoxiumVault
/// @notice Post-quantum smart vault for Robinhood Chain.
///  - Master authority = offline PQ keys (ML-DSA-65 operational, SLH-DSA-128s recovery).
///  - MCP AI agents get scoped session keys with a daily USDG cap.
///  - Guardians can trigger a pre-armed (PQ-signed) evacuation that can ONLY pay the cold address.
///  - A pre-signed duress order (canary) locks the vault down.
contract NoxiumVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------- types
    uint8 public constant SCHEME_ML_DSA_65 = 0;
    uint8 public constant SCHEME_SLH_DSA_128S = 1;

    bytes32 public constant DOMAIN_TAG = keccak256("NoxiumVault.v1");
    bytes32 public constant ACT_ADD_AGENT = keccak256("ADD_AGENT");
    bytes32 public constant ACT_REVOKE_AGENT = keccak256("REVOKE_AGENT");
    bytes32 public constant ACT_SET_GUARDIAN = keccak256("SET_GUARDIAN");
    bytes32 public constant ACT_WITHDRAW = keccak256("WITHDRAW");
    bytes32 public constant ACT_CANCEL_WITHDRAWAL = keccak256("CANCEL_WITHDRAWAL");
    bytes32 public constant ACT_ARM_EVACUATION = keccak256("ARM_EVACUATION");
    bytes32 public constant ACT_ROTATE_KEYS = keccak256("ROTATE_KEYS");
    bytes32 public constant ACT_UNLOCK = keccak256("UNLOCK");
    bytes32 public constant ACT_DURESS_LOCKDOWN = keccak256("DURESS_LOCKDOWN");

    /// @dev Spending is a token bucket: `spent` decays by dailyCap per 24h, so no rolling 24h window
    ///      can move more than 2x the cap and no instant can move more than 1x (audit L-2).
    struct Agent {
        uint128 dailyCap;
        uint128 spent; // outstanding spend at `lastSpendAt`
        uint64 lastSpendAt;
        bool active;
        bool restrictRecipients;
        uint64 authEpoch; // must equal vault authEpoch; rotateKeys bumps it (audit M-3)
        uint64 recipientEpoch; // allowlist generation; bumped on every add/revoke (audit M-2)
        uint64 activeFrom; // an added or changed agent can pay only after WITHDRAW_DELAY
        uint64 lockdownEpoch; // unlock after a lockdown revokes every agent (owner re-adds the real ones)
    }

    struct EvacuationOrder {
        address coldAddress;
        address[] tokens;
        bool includeNative;
        uint64 policyVersion;
        bytes32 salt;
    }

    // ---------------------------------------------------------------- storage
    IPQVerifier public immutable verifier;
    IERC20 public immutable usdg;

    /// @notice Scheme of the master and duress keys: 0 = ML-DSA-65, 1 = SLH-DSA-128s. Fixed at deploy.
    uint8 public immutable masterScheme;
    bytes32 public masterKey; // keccak256(master public key) — everyday admin actions
    bytes32 public recoveryKey; // keccak256(SLH-DSA-128s public key) — recovery
    bytes32 public duressKey; // keccak256(duress public key), same scheme as the master key
    address public coldAddress;

    uint64 public policyVersion;
    uint64 public lockdownEpoch; // bumps on unlock → old duress canaries die
    uint256 public actionNonce; // master-key actions
    uint256 public recoveryNonce; // recovery-key actions: a stolen master key cannot burn it (audit H-1)
    uint64 public authEpoch; // bumped by rotateKeys: every agent and guardian authorised before it dies
    bool public lockedDown;

    mapping(address => Agent) public agents;
    mapping(address => mapping(uint64 => mapping(address => bool))) internal _recipientAllowed;
    mapping(address => uint64) internal _guardianEpoch; // authEpoch + 1 while enabled, 0 = not a guardian
    mapping(bytes32 => uint64) internal _armedEpoch; // lockdownEpoch + 1 at arming (audit L-1)

    /// @notice A withdrawal to anything but the cold address waits this long, so a stolen master key
    ///         cannot drain the vault before the owner (or a guardian) locks it down.
    uint256 public constant WITHDRAW_DELAY = 24 hours;
    /// @notice A queued withdrawal not executed within this window after `readyAt` expires.
    uint256 public constant WITHDRAW_EXPIRY = 7 days;

    struct PendingWithdrawal {
        address token;
        uint64 readyAt;
        address to;
        uint64 lockdownEpoch; // unlock after a lockdown cancels it
        uint64 authEpoch; // key rotation cancels it
        uint256 amount;
    }

    mapping(uint256 => PendingWithdrawal) public pendingWithdrawals;
    uint256 public nextWithdrawalId;
    /// @dev guardian removal also waits WITHDRAW_DELAY, so a stolen master key cannot switch the
    ///      owner's guardians off and then drain the vault unwatched; 0 = no removal pending
    mapping(address => uint64) internal _guardianUntil;

    // ---------------------------------------------------------------- events
    event PQActionExecuted(bytes32 indexed actionType, uint256 nonce, uint8 scheme);
    event AgentAdded(address indexed agent, uint128 dailyCap, bool restrictRecipients, address[] recipients, uint64 activeFrom);
    event AgentRevoked(address indexed agent);
    event AgentPaid(address indexed agent, address indexed to, uint256 amount, bytes32 memo);
    event GuardianSet(address indexed guardian, bool enabled);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    event WithdrawalQueued(uint256 indexed id, address indexed token, address indexed to, uint256 amount, uint64 readyAt);
    event WithdrawalExecuted(uint256 indexed id);
    event WithdrawalAborted(uint256 indexed id);
    event GuardianRemovalScheduled(address indexed guardian, uint64 effectiveAt);
    event EvacuationArmed(bytes32 indexed orderHash, EvacuationOrder order);
    event EvacuationAssetFailed(bytes32 indexed orderHash, address indexed token);
    event EvacuationTriggered(bytes32 indexed orderHash, address indexed by);
    event LockedDown(address indexed by, bool duress);
    event Unlocked(uint64 newEpoch);
    event KeysRotated(uint64 newPolicyVersion, bytes32 masterKey, bytes32 recoveryKey, bytes32 duressKey, address coldAddress);

    // ---------------------------------------------------------------- errors
    error InvalidPQProof();
    error VaultLockedDown();
    error NotAgent();
    error NotGuardian();
    error CapExceeded(uint256 remaining);
    error RecipientNotAllowed();
    error EvacuationNotArmed();
    error BadOrder();
    error NativeTransferFailed();
    error ZeroAddress();
    error UnknownScheme();
    error BadKeys();
    error NotLockedDown();
    error NoSuchWithdrawal();
    error AgentNotActiveYet(uint64 activeFrom);
    error WithdrawalNotReady(uint64 readyAt);
    error WithdrawalCancelled();
    error WithdrawalExpired();

    modifier notLocked() {
        if (lockedDown) revert VaultLockedDown();
        _;
    }

    constructor(
        IPQVerifier _verifier,
        IERC20 _usdg,
        bytes32 _masterKey,
        bytes32 _recoveryKey,
        bytes32 _duressKey,
        address _coldAddress,
        uint8 _masterScheme
    ) {
        if (address(_verifier) == address(0) || address(_usdg) == address(0) || _coldAddress == address(0)) {
            revert ZeroAddress();
        }
        if (_masterScheme > SCHEME_SLH_DSA_128S) revert UnknownScheme();
        _checkKeys(_masterKey, _recoveryKey, _duressKey);
        masterScheme = _masterScheme;
        verifier = _verifier;
        usdg = _usdg;
        masterKey = _masterKey;
        recoveryKey = _recoveryKey;
        duressKey = _duressKey;
        coldAddress = _coldAddress;
        policyVersion = 1;
    }

    receive() external payable {}

    // ================================================================ digests
    /// @notice Digest the offline vault must sign for the NEXT nonce-bound PQ action.
    function computeDigest(bytes32 actionType, bytes memory params) public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TAG, block.chainid, address(this), actionType, _nonceFor(actionType), policyVersion, keccak256(params))
        );
    }

    /// @notice Nonce-independent digest for the pre-signed duress canary.
    function duressDigest() public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TAG, block.chainid, address(this), ACT_DURESS_LOCKDOWN, lockdownEpoch, policyVersion)
        );
    }

    function evacuationOrderHash(EvacuationOrder calldata o) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                DOMAIN_TAG, block.chainid, address(this), o.coldAddress, o.tokens, o.includeNative, o.policyVersion, o.salt
            )
        );
    }

    function _isRecoveryAction(bytes32 actionType) internal pure returns (bool) {
        return actionType == ACT_ROTATE_KEYS || actionType == ACT_UNLOCK;
    }

    /// @notice The nonce a signature for `actionType` must be bound to.
    function _nonceFor(bytes32 actionType) internal view returns (uint256) {
        return _isRecoveryAction(actionType) ? recoveryNonce : actionNonce;
    }

    function _authorize(uint8 scheme, bytes32 key, bytes32 actionType, bytes memory params, bytes calldata proof)
        internal
    {
        bytes32 digest = computeDigest(actionType, params);
        if (!verifier.verify(scheme, key, digest, proof)) revert InvalidPQProof();
        bool recovery = _isRecoveryAction(actionType);
        emit PQActionExecuted(actionType, recovery ? recoveryNonce : actionNonce, scheme);
        unchecked {
            if (recovery) recoveryNonce++;
            else actionNonce++;
        }
    }

    function _checkKeys(bytes32 m, bytes32 r, bytes32 d) internal pure {
        if (m == 0 || r == 0 || d == 0 || m == r || m == d || r == d) revert BadKeys();
    }

    // ================================================================ ML-DSA-65 actions
    function addAgent(
        address agent,
        uint128 dailyCap,
        bool restrictRecipients,
        address[] calldata recipients,
        bytes calldata proof
    ) external notLocked {
        if (agent == address(0)) revert ZeroAddress();
        _authorize(
            masterScheme,
            masterKey,
            ACT_ADD_AGENT,
            abi.encode(agent, dailyCap, restrictRecipients, recipients),
            proof
        );
        Agent storage a = agents[agent];
        // re-adding keeps outstanding spend only if it belongs to the current authority
        if (a.authEpoch != authEpoch) {
            a.spent = 0;
            a.lastSpendAt = uint64(block.timestamp);
        }
        a.dailyCap = dailyCap;
        a.active = true;
        a.restrictRecipients = restrictRecipients;
        a.authEpoch = authEpoch;
        // Same delay as a withdrawal: otherwise a stolen master key could add itself as an agent with
        // an unlimited cap and pay itself at once, skipping the withdrawal timelock.
        a.activeFrom = uint64(block.timestamp + WITHDRAW_DELAY);
        a.lockdownEpoch = lockdownEpoch;
        unchecked {
            a.recipientEpoch++; // previous allowlist no longer applies
        }
        for (uint256 i; i < recipients.length; ++i) {
            _recipientAllowed[agent][a.recipientEpoch][recipients[i]] = true;
        }
        emit AgentAdded(agent, dailyCap, restrictRecipients, recipients, a.activeFrom);
    }

    /// @dev Allowed even during lockdown.
    function revokeAgent(address agent, bytes calldata proof) external {
        _authorize(masterScheme, masterKey, ACT_REVOKE_AGENT, abi.encode(agent), proof);
        agents[agent].active = false;
        unchecked {
            agents[agent].recipientEpoch++;
        }
        emit AgentRevoked(agent);
    }

    /// @dev Blocked during lockdown so a stolen master key cannot disable guardians (audit H-1);
    ///      recovery removes every guardian with rotateKeys.
    function setGuardian(address guardian, bool enabled, bytes calldata proof) external notLocked {
        if (guardian == address(0)) revert ZeroAddress();
        _authorize(masterScheme, masterKey, ACT_SET_GUARDIAN, abi.encode(guardian, enabled), proof);
        if (enabled) {
            _guardianEpoch[guardian] = authEpoch + 1;
            _guardianUntil[guardian] = 0;
            emit GuardianSet(guardian, true);
        } else if (guardians(guardian) && _guardianUntil[guardian] == 0) {
            uint64 at = uint64(block.timestamp + WITHDRAW_DELAY);
            _guardianUntil[guardian] = at;
            emit GuardianRemovalScheduled(guardian, at);
        }
    }

    /// @param token address(0) = native ETH
    function withdraw(address token, address to, uint256 amount, bytes calldata proof)
        external
        notLocked
        nonReentrant
    {
        if (to == address(0)) revert ZeroAddress();
        _authorize(masterScheme, masterKey, ACT_WITHDRAW, abi.encode(token, to, amount), proof);
        if (to == coldAddress) {
            _send(token, to, amount);
            emit Withdrawn(token, to, amount);
            return;
        }
        uint256 id = nextWithdrawalId++;
        uint64 readyAt = uint64(block.timestamp + WITHDRAW_DELAY);
        pendingWithdrawals[id] = PendingWithdrawal(token, readyAt, to, lockdownEpoch, authEpoch, amount);
        emit WithdrawalQueued(id, token, to, amount, readyAt);
    }

    /// @notice Drop a queued withdrawal (wrong amount or recipient). Moves no funds; allowed while locked.
    function cancelWithdrawal(uint256 id, bytes calldata proof) external {
        if (pendingWithdrawals[id].readyAt == 0) revert NoSuchWithdrawal();
        _authorize(masterScheme, masterKey, ACT_CANCEL_WITHDRAWAL, abi.encode(id), proof);
        delete pendingWithdrawals[id];
        emit WithdrawalAborted(id);
    }

    /// @notice Pay out a queued withdrawal once its delay has passed. Anyone may call it: the
    ///         token, recipient and amount were fixed by the PQ signature.
    function executeWithdrawal(uint256 id) external notLocked nonReentrant {
        PendingWithdrawal memory p = pendingWithdrawals[id];
        if (p.readyAt == 0) revert NoSuchWithdrawal();
        if (p.lockdownEpoch != lockdownEpoch || p.authEpoch != authEpoch) revert WithdrawalCancelled();
        if (block.timestamp < p.readyAt) revert WithdrawalNotReady(p.readyAt);
        if (block.timestamp > p.readyAt + WITHDRAW_EXPIRY) revert WithdrawalExpired();
        delete pendingWithdrawals[id];
        _send(p.token, p.to, p.amount);
        emit WithdrawalExecuted(id);
        emit Withdrawn(p.token, p.to, p.amount);
    }

    /// @notice Arm a PQ-signed evacuation order so guardians can fire it later with no PQ proof.
    function armEvacuation(EvacuationOrder calldata order, bytes calldata proof) external notLocked {
        if (order.coldAddress != coldAddress || order.policyVersion != policyVersion) revert BadOrder();
        bytes32 h = evacuationOrderHash(order);
        _authorize(masterScheme, masterKey, ACT_ARM_EVACUATION, abi.encode(h), proof);
        _armedEpoch[h] = lockdownEpoch + 1;
        emit EvacuationArmed(h, order);
    }

    // ================================================================ SLH-DSA recovery actions
    function rotateKeys(
        bytes32 newMasterKey,
        bytes32 newRecoveryKey,
        bytes32 newDuressKey,
        address newColdAddress,
        bytes calldata proof
    ) external {
        if (newColdAddress == address(0)) revert ZeroAddress();
        _checkKeys(newMasterKey, newRecoveryKey, newDuressKey);
        _authorize(
            SCHEME_SLH_DSA_128S,
            recoveryKey,
            ACT_ROTATE_KEYS,
            abi.encode(newMasterKey, newRecoveryKey, newDuressKey, newColdAddress),
            proof
        );
        masterKey = newMasterKey;
        recoveryKey = newRecoveryKey;
        duressKey = newDuressKey;
        coldAddress = newColdAddress;
        unchecked {
            policyVersion++; // invalidates armed evacuations + duress canaries
            authEpoch++; // revokes every agent and guardian added under the old keys (audit M-3)
        }
        emit KeysRotated(policyVersion, newMasterKey, newRecoveryKey, newDuressKey, newColdAddress);
    }

    function unlock(bytes calldata proof) external {
        if (!lockedDown) revert NotLockedDown(); // audit L-5: don't silently kill the duress canary
        _authorize(SCHEME_SLH_DSA_128S, recoveryKey, ACT_UNLOCK, "", proof);
        lockedDown = false;
        unchecked {
            lockdownEpoch++;
        }
        emit Unlocked(lockdownEpoch);
    }

    // ================================================================ duress / guardian
    /// @notice Submit the pre-signed duress canary (signed by the duress key). Anyone may relay it.
    function duressLockdown(bytes calldata proof) external {
        if (!verifier.verify(masterScheme, duressKey, duressDigest(), proof)) revert InvalidPQProof();
        lockedDown = true;
        emit LockedDown(msg.sender, true);
    }

    function guardianLockdown() external {
        if (!guardians(msg.sender)) revert NotGuardian();
        lockedDown = true;
        emit LockedDown(msg.sender, false);
    }

    /// @notice Fire an armed evacuation: sweeps listed assets to the cold address and locks the vault.
    function triggerEvacuation(EvacuationOrder calldata order) external nonReentrant {
        if (!guardians(msg.sender)) revert NotGuardian();
        bytes32 h = evacuationOrderHash(order);
        if (!armedEvacuations(h)) revert EvacuationNotArmed();
        if (order.policyVersion != policyVersion || order.coldAddress != coldAddress) revert BadOrder();

        // Lock first; one frozen/paused/broken asset must not cancel the rest (audit M-1).
        // The order stays usable until unlock, so a failed asset can be retried while locked.
        lockedDown = true;
        for (uint256 i; i < order.tokens.length; ++i) {
            if (!_sweepToken(order.tokens[i], order.coldAddress)) emit EvacuationAssetFailed(h, order.tokens[i]);
        }
        if (order.includeNative && address(this).balance > 0) {
            (bool ok,) = order.coldAddress.call{value: address(this).balance}("");
            if (!ok) emit EvacuationAssetFailed(h, address(0));
        }
        emit EvacuationTriggered(h, msg.sender);
        emit LockedDown(msg.sender, false);
    }

    // ================================================================ MCP agent spending
    function agentPay(address to, uint256 amount, bytes32 memo) external notLocked nonReentrant {
        Agent storage a = agents[msg.sender];
        if (!a.active || a.authEpoch != authEpoch || a.lockdownEpoch != lockdownEpoch) revert NotAgent();
        if (block.timestamp < a.activeFrom) revert AgentNotActiveYet(a.activeFrom);
        if (a.restrictRecipients && !_recipientAllowed[msg.sender][a.recipientEpoch][to]) revert RecipientNotAllowed();

        uint256 outstanding = _outstanding(a);
        uint256 remaining = a.dailyCap > outstanding ? a.dailyCap - outstanding : 0;
        if (amount > remaining) revert CapExceeded(remaining);
        a.spent = uint128(outstanding + amount);
        a.lastSpendAt = uint64(block.timestamp);

        usdg.safeTransfer(to, amount);
        emit AgentPaid(msg.sender, to, amount, memo);
    }

    function remainingAllowance(address agent) external view returns (uint256) {
        Agent storage a = agents[agent];
        if (!a.active || a.authEpoch != authEpoch || a.lockdownEpoch != lockdownEpoch || lockedDown || block.timestamp < a.activeFrom) return 0;
        uint256 outstanding = _outstanding(a);
        return a.dailyCap > outstanding ? a.dailyCap - outstanding : 0;
    }

    /// @notice Spend still counted against the cap; it refills linearly at dailyCap per 24h.
    function _outstanding(Agent storage a) internal view returns (uint256) {
        uint256 refill = (uint256(a.dailyCap) * (block.timestamp - a.lastSpendAt)) / 1 days;
        return a.spent > refill ? a.spent - refill : 0;
    }

    // ================================================================ views
    function guardians(address g) public view returns (bool) {
        uint64 until = _guardianUntil[g];
        return _guardianEpoch[g] == authEpoch + 1 && (until == 0 || block.timestamp < until);
    }

    /// @notice Armed for the current lockdown epoch (dies on unlock and, via policyVersion, on rotation).
    function armedEvacuations(bytes32 h) public view returns (bool) {
        return _armedEpoch[h] == lockdownEpoch + 1;
    }

    function agentRecipientAllowed(address agent, address to) external view returns (bool) {
        return _recipientAllowed[agent][agents[agent].recipientEpoch][to];
    }

    // ================================================================ internal
    /// @dev Never reverts: returns false if the token has no code, balanceOf fails, or the transfer fails.
    function _sweepToken(address token, address to) internal returns (bool) {
        if (token.code.length == 0) return false;
        (bool ok, bytes memory r) = token.staticcall(abi.encodeCall(IERC20.balanceOf, (address(this))));
        if (!ok || r.length < 32) return false;
        uint256 bal = abi.decode(r, (uint256));
        if (bal == 0) return true;
        (ok, r) = token.call(abi.encodeCall(IERC20.transfer, (to, bal)));
        return ok && (r.length == 0 || (r.length >= 32 && abi.decode(r, (uint256)) != 0));
    }

    function _send(address token, address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
