// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {DeployMainnet} from "../script/DeployMainnet.s.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {NoxiumVault} from "../src/NoxiumVault.sol";
import {SlhDsaPQVerifier} from "../src/verifiers/SlhDsaPQVerifier.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract EighteenDecimals is ERC20("Wrong", "W") {}

contract DeployScriptsTest is Test {
    DeployMainnet script;
    MockUSDG usdg;
    address cold = address(0xC01D);

    function setUp() public {
        script = new DeployMainnet();
        usdg = new MockUSDG();
        vm.setEnv("USDG_ADDRESS", vm.toString(address(usdg)));
        vm.setEnv("MASTER_KEY", vm.toString(keccak256("m")));
        vm.setEnv("RECOVERY_KEY", vm.toString(keccak256("s")));
        vm.setEnv("DURESS_KEY", vm.toString(keccak256("d")));
        vm.setEnv("COLD_ADDRESS", vm.toString(cold));
    }

    function test_TestnetScriptRefusesMainnet() public {
        Deploy d = new Deploy();
        vm.chainId(4663);
        vm.expectRevert("mock verifier: testnet only");
        d.run();
    }

    function test_MainnetDeploysWithoutMocks() public {
        vm.chainId(4663);
        (SlhDsaPQVerifier verifier, NoxiumVault vault) = script.run();
        assertEq(vault.masterScheme(), 1);
        assertEq(address(vault.verifier()), address(verifier));
        assertEq(address(vault.usdg()), address(usdg));
        assertEq(vault.coldAddress(), cold);
    }

    function test_MainnetRefusesOtherChains() public {
        vm.chainId(46630);
        vm.expectRevert("DeployMainnet: chain 4663 only");
        script.run();
    }

    function _good() internal view returns (DeployMainnet.Params memory p) {
        p = DeployMainnet.Params(address(usdg), keccak256("m"), keccak256("s"), keccak256("d"), cold);
    }

    function test_PreflightAcceptsGoodParams() public {
        vm.chainId(4663);
        script.preflight(_good());
    }

    function test_MainnetRefusesUsdgWithoutCode() public {
        vm.chainId(4663);
        DeployMainnet.Params memory p = _good();
        p.usdg = address(0xD00D);
        vm.expectRevert("DeployMainnet: USDG has no code");
        script.preflight(p);
    }

    function test_MainnetRefusesWrongDecimals() public {
        vm.chainId(4663);
        DeployMainnet.Params memory p = _good();
        p.usdg = address(new EighteenDecimals());
        vm.expectRevert("DeployMainnet: USDG must have 6 decimals");
        script.preflight(p);
    }

    function test_MainnetRefusesZeroKey() public {
        vm.chainId(4663);
        DeployMainnet.Params memory p = _good();
        p.recovery = bytes32(0);
        vm.expectRevert("DeployMainnet: key commitment is zero");
        script.preflight(p);
    }

    function test_MainnetRefusesReusedKeys() public {
        vm.chainId(4663);
        DeployMainnet.Params memory p = _good();
        p.duress = p.master;
        vm.expectRevert("DeployMainnet: key commitments must differ");
        script.preflight(p);
    }

    function test_MainnetRefusesZeroCold() public {
        vm.chainId(4663);
        DeployMainnet.Params memory p = _good();
        p.cold = address(0);
        vm.expectRevert("DeployMainnet: COLD_ADDRESS is zero");
        script.preflight(p);
    }

    function test_SelfTestAcceptsRealVerifier() public {
        script.selfTest(new SlhDsaPQVerifier());
    }

    function test_SelfTestRejectsAlwaysTrueVerifier() public {
        AlwaysTrue t = new AlwaysTrue();
        vm.expectRevert("DeployMainnet: verifier accepted a wrong digest");
        script.selfTest(IPQVerifier(address(t)));
    }

    function test_TestnetDeploysRealVerifierByDefault() public {
        Deploy d = new Deploy();
        vm.chainId(46630);
        d.run();
    }
}

contract AlwaysTrue {
    function verify(uint8, bytes32, bytes32, bytes calldata) external pure returns (bool) {
        return true;
    }
}
