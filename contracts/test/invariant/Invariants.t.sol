// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {Handler} from "./Handler.sol";

/// @notice The eight rules of the architecture document, checked after random
/// sequences of operations.
///   1. In every market total debt never exceeds total supply.
///   2. The engine's balance of each token covers its idle supply and its collateral.
///   3. The shares of the positions add up to the market totals.
///   4. borrow and withdrawCollateral cannot take a position outside the LTV.
///   5. Accruing interest does not lower the value of a supply share.
///   6. A liquidation does not lower a position's health factor.
///   7. minted never passes mintCap.
///   8. The router's balance is zero after every operation.
contract InvariantsTest is Test {
    Handler internal handler;

    /// The demo system: no guarantee layer.
    function _withVault() internal pure virtual returns (bool) {
        return false;
    }

    function setUp() public {
        handler = new Handler(_withVault());
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: handler.selectors()}));
    }

    function invariant_1_borrowWithinSupply() public view {
        handler.checkBorrowWithinSupply();
    }

    function invariant_2_engineHoldsWhatItOwes() public view {
        handler.checkEngineHoldsWhatItOwes();
    }

    function invariant_3_positionsAddUp() public view {
        handler.checkPositionsAddUp();
    }

    /// Rules 4, 5, 6 and 8 are about single operations. The handler checks them at the
    /// moment they happen and records the first one that breaks.
    function invariant_4_5_6_8_operationRules() public view {
        assertEq(handler.violation(), "");
    }

    function invariant_7_mintCap() public view {
        handler.checkMintCap();
    }

    function invariant_poolReserves() public view {
        handler.checkPoolReserves();
    }

    function invariant_vaultHoldsItsInsurance() public view {
        handler.checkVaultHoldsItsInsurance();
    }
}

/// @notice The same rules with the GuaranteeVault connected: the insurance fund takes
/// its share of fees and premiums and pays bad debt before the lenders do.
contract InvariantsWithVaultTest is InvariantsTest {
    function _withVault() internal pure override returns (bool) {
        return true;
    }
}
