// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {NoxiumVault} from "../src/NoxiumVault.sol";
import {SlhDsaPQVerifier} from "../src/verifiers/SlhDsaPQVerifier.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

/// @notice Production deploy for Robinhood Chain mainnet (chainId 4663). No mocks:
///         every PQ signature is checked on-chain by SlhDsaPQVerifier (SLH-DSA-SHA2-128s, FIPS 205),
///         and all three vault keys (master, recovery, duress) are SLH-DSA keys.
/// env:
///   USDG_ADDRESS                           canonical USDG token on this chain (6 decimals)
///   MASTER_KEY, RECOVERY_KEY, DURESS_KEY   commitments from `noxium-vault keys` (SLH-DSA profile)
///   COLD_ADDRESS                           evacuation destination (hardware wallet or Safe)
contract DeployMainnet is Script {
    uint256 public constant ROBINHOOD_MAINNET = 4663;
    uint8 public constant SCHEME_SLH_DSA_128S = 1;

    struct Params {
        address usdg;
        bytes32 master;
        bytes32 recovery;
        bytes32 duress;
        address cold;
    }

    function readParams() public view returns (Params memory p) {
        p.usdg = vm.envAddress("USDG_ADDRESS");
        p.master = vm.envBytes32("MASTER_KEY");
        p.recovery = vm.envBytes32("RECOVERY_KEY");
        p.duress = vm.envBytes32("DURESS_KEY");
        p.cold = vm.envAddress("COLD_ADDRESS");
    }

    /// Every check that can be made before broadcasting. Reverts with a readable reason.
    function preflight(Params memory p) public view {
        require(block.chainid == ROBINHOOD_MAINNET, "DeployMainnet: chain 4663 only");
        require(p.usdg.code.length > 0, "DeployMainnet: USDG has no code");
        require(IERC20Metadata(p.usdg).decimals() == 6, "DeployMainnet: USDG must have 6 decimals");
        require(p.master != 0 && p.recovery != 0 && p.duress != 0, "DeployMainnet: key commitment is zero");
        require(
            p.master != p.recovery && p.master != p.duress && p.recovery != p.duress,
            "DeployMainnet: key commitments must differ"
        );
        require(p.cold != address(0), "DeployMainnet: COLD_ADDRESS is zero");
    }

    /// The deployed verifier must accept a known-good signature and reject a tampered one
    /// (vector signed by the TypeScript signer and cross-checked by the Rust fips205 crate).
    function selfTest(IPQVerifier verifier) public view {
        string memory j = vm.readFile("../zk-verifier/core/tests/vectors.json");
        bytes memory proof = bytes.concat(vm.parseJsonBytes(j, ".slhdsa.publicKey"), vm.parseJsonBytes(j, ".slhdsa.signature"));
        bytes32 c = vm.parseJsonBytes32(j, ".slhdsa.keyCommitment");
        bytes32 d = vm.parseJsonBytes32(j, ".slhdsa.digest");
        require(verifier.verify(SCHEME_SLH_DSA_128S, c, d, proof), "DeployMainnet: verifier rejected a valid signature");
        require(!verifier.verify(SCHEME_SLH_DSA_128S, c, d ^ bytes32(uint256(1)), proof), "DeployMainnet: verifier accepted a wrong digest");
    }

    function run() external returns (SlhDsaPQVerifier verifier, NoxiumVault vault) {
        Params memory p = readParams();
        preflight(p);
        vm.startBroadcast();
        verifier = new SlhDsaPQVerifier();
        vm.stopBroadcast();
        selfTest(verifier);
        vm.startBroadcast();
        vault = new NoxiumVault(
            IPQVerifier(address(verifier)), IERC20(p.usdg), p.master, p.recovery, p.duress, p.cold, SCHEME_SLH_DSA_128S
        );
        vm.stopBroadcast();
        console.log("SlhDsaPQVerifier", address(verifier));
        console.log("NoxiumVault     ", address(vault));
    }
}
