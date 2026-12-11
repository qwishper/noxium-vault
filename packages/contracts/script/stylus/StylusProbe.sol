// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IArbWasm {
    function activateProgram(address program) external payable returns (uint16 version, uint256 dataFee);
}

/// @notice Used only inside eth_call with state overrides: activates a Stylus program and
///         measures one call to it, so activation and gas can be checked without deploying.
contract StylusProbe {
    function run(address program, bytes calldata data)
        external
        payable
        returns (uint16 version, uint256 dataFee, uint256 gasUsed, bool ok, bytes memory ret)
    {
        (version, dataFee) = IArbWasm(address(0x71)).activateProgram{value: msg.value}(program);
        uint256 g = gasleft();
        (ok, ret) = program.staticcall(data);
        gasUsed = g - gasleft();
    }
}
