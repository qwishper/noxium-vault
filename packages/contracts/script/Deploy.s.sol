// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {NoxiumVault} from "../src/NoxiumVault.sol";
import {MockPQVerifier} from "../src/mocks/MockPQVerifier.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {SlhDsaPQVerifier} from "../src/verifiers/SlhDsaPQVerifier.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Testnet / local deploy with a mock USDG. Never on mainnet (chainId 4663).
/// env: MASTER_KEY, RECOVERY_KEY, DURESS_KEY (bytes32 commitments), COLD_ADDRESS
///      USE_MOCK_VERIFIER=true  use MockPQVerifier (relayer-attested, ML-DSA master key) instead of
///                              the real on-chain SLH-DSA verifier
contract Deploy is Script {
    uint256 constant ROBINHOOD_MAINNET = 4663;

    function run() external {
        require(block.chainid != ROBINHOOD_MAINNET, "mock verifier: testnet only");
        bool mock = vm.envOr("USE_MOCK_VERIFIER", false);
        vm.startBroadcast();
        IPQVerifier verifier = mock ? IPQVerifier(address(new MockPQVerifier())) : IPQVerifier(address(new SlhDsaPQVerifier()));
        MockUSDG usdg = new MockUSDG();
        NoxiumVault vault = new NoxiumVault(
            verifier,
            IERC20(address(usdg)),
            vm.envBytes32("MASTER_KEY"),
            vm.envBytes32("RECOVERY_KEY"),
            vm.envBytes32("DURESS_KEY"),
            vm.envAddress("COLD_ADDRESS"),
            mock ? 0 : 1
        );
        vm.stopBroadcast();
        console.log(mock ? "MockPQVerifier  " : "SlhDsaPQVerifier", address(verifier));
        console.log("MockUSDG        ", address(usdg));
        console.log("NoxiumVault     ", address(vault));
    }
}
