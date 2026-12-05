// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IAavePool} from "../interfaces/IAave.sol";
import {Errors} from "../libraries/Errors.sol";

/// @title AaveWrapper
/// @notice Shares of an Aave V3 aToken position, on the chain the aToken lives on.
///
/// An aToken's balance grows by itself as interest accrues. A token like that cannot be
/// locked in a bridge: the interest would pile up in the lock while the copies on the
/// other chain stay the same. This vault holds the aTokens and hands out shares whose
/// number never changes. The interest shows up in what one share is worth, `rate()`,
/// and that number is what the L1 uses as the fund value of the bridged token.
///
/// Shares have 18 decimals whatever the aToken has, so the bridged copy needs no scaling.
/// The gap in decimals doubles as the virtual share offset against share inflation.
contract AaveWrapper is ERC4626 {
    using SafeERC20 for IERC20;

    /// @notice The Aave pool the aToken belongs to.
    IAavePool public immutable pool;
    /// @notice The token supplied to Aave, for example USDC.
    IERC20 public immutable underlying;

    uint8 private immutable _offset;

    constructor(IERC20 aToken, IERC20 underlying_, IAavePool pool_, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        ERC4626(aToken)
    {
        if (address(underlying_) == address(0) || address(pool_) == address(0)) revert Errors.ZeroAddress();
        uint8 assetDecimals = IERC20Metadata(address(aToken)).decimals();
        if (assetDecimals > 18) revert Errors.InvalidDecimals(address(aToken));
        underlying = underlying_;
        pool = pool_;
        _offset = 18 - assetDecimals;
    }

    /// @notice Takes the underlying token, supplies it to Aave and mints shares.
    function depositUnderlying(uint256 assets, address receiver) external returns (uint256 shares) {
        if (assets == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        // priced before the supply, like any ERC-4626 deposit
        shares = previewDeposit(assets);

        underlying.safeTransferFrom(msg.sender, address(this), assets);
        underlying.forceApprove(address(pool), assets);
        pool.supply(address(underlying), assets, address(this), 0);

        _mint(receiver, shares);
        emit Deposit(msg.sender, receiver, assets, shares);
    }

    /// @notice Burns shares and pays out the underlying token straight from Aave.
    function redeemToUnderlying(uint256 shares, address receiver, address owner) external returns (uint256 assets) {
        if (shares == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        if (msg.sender != owner) _spendAllowance(owner, msg.sender, shares);

        assets = previewRedeem(shares);
        _burn(owner, shares);
        pool.withdraw(address(underlying), assets, receiver);

        emit Withdraw(msg.sender, receiver, owner, assets, shares);
    }

    /// @notice What one share is worth in the underlying token, with 18 decimals.
    /// Starts at 1e18 and grows with the interest Aave pays.
    /// @dev Taken from the totals and not from the value of a single share: a token with
    /// two decimals would otherwise give a rate in steps of a whole percent.
    function rate() external view returns (uint256) {
        return Math.mulDiv(totalAssets() + 1, 10 ** (18 + _offset), totalSupply() + 10 ** _offset);
    }

    function _decimalsOffset() internal view override returns (uint8) {
        return _offset;
    }
}
