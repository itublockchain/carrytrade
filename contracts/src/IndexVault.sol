// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {RegistryAuth} from "./base/RegistryAuth.sol";
import {Component, IIndexVault} from "./interfaces/IIndexVault.sol";
import {IPriceModule} from "./interfaces/IPriceModule.sol";
import {Asset, IRegistry} from "./interfaces/IRegistry.sol";
import {ISwapPool, Pool} from "./interfaces/ISwapPool.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {MathLib} from "./libraries/MathLib.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title IndexVault
/// @notice The carry index. Holds several rate tokens at set weights and gives one share
/// token in return. It does not borrow and uses no leverage, so there is nothing to
/// liquidate. The product for somebody who does not want to build a position: deposit
/// dollars, hold the world's interest rate basket.
///
/// share price = dollar value of the tokens in the vault / shares in circulation
///
/// The price rises as interest accrues in the fund values and falls when the basket's
/// currencies lose against the dollar.
///
/// @dev ERC-4626 with WUSDC as the asset.
///  - Shares are minted for the value a deposit adds after the swap fees, so the cost
///    of entering is paid by whoever enters and not by the holders.
///  - mint and withdraw are switched off (maxMint and maxWithdraw return 0). An exact
///    output cannot be promised when every deposit and redemption is a set of swaps.
///  - The management fee is not a transfer. It is paid by minting shares to the fee
///    recipient as time passes, which shows up as a slightly slower share price.
///  - The first deposit should come from the team at deployment and stay in.
contract IndexVault is IIndexVault, ERC4626, RegistryAuth, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using MathLib for uint256;
    using Math for uint256;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;

    /// @notice New weights wait this long, so everybody can see them first.
    uint256 public constant WEIGHT_DELAY = 48 hours;
    uint256 public constant REBALANCE_PERIOD = 30 days;
    /// @notice A weight this far from its target allows a rebalance before the month is over.
    uint256 public constant DRIFT_BPS = 500;
    /// @notice No single currency may be more than 40% of the basket.
    uint256 public constant MAX_CURRENCY_BPS = 4000;
    uint16 public constant MAX_MANAGEMENT_FEE_BPS = 200;

    IPriceModule public immutable priceModule;
    ISwapPool public immutable swapPool;
    /// @notice Annual management fee, 50 for 0.5%.
    uint16 public immutable managementFeeBps;
    address public immutable feeRecipient;

    Component[] internal _components;
    uint16[] internal _pendingBps;
    uint40 public weightsEffectiveAt;
    uint40 public lastRebalance;
    uint40 public lastFeeAccrual;

    constructor(
        IRegistry registry_,
        IPriceModule priceModule_,
        ISwapPool swapPool_,
        IERC20 asset_,
        string memory name_,
        string memory symbol_,
        address feeRecipient_,
        uint16 managementFeeBps_,
        address[] memory tokens,
        uint16[] memory targetBps
    ) ERC20(name_, symbol_) ERC4626(asset_) RegistryAuth(registry_) {
        if (address(priceModule_) == address(0) || address(swapPool_) == address(0) || feeRecipient_ == address(0)) {
            revert Errors.ZeroAddress();
        }
        if (managementFeeBps_ > MAX_MANAGEMENT_FEE_BPS || tokens.length != targetBps.length) {
            revert Errors.InvalidParams();
        }
        priceModule = priceModule_;
        swapPool = swapPool_;
        feeRecipient = feeRecipient_;
        managementFeeBps = managementFeeBps_;

        for (uint256 i; i < tokens.length; ++i) {
            _addComponent(tokens[i]);
            _components[i].targetBps = targetBps[i];
        }
        _checkWeights(targetBps);
        lastRebalance = uint40(block.timestamp);
        lastFeeAccrual = uint40(block.timestamp);
    }

    // =========================================================================
    // Value
    // =========================================================================

    /// @notice Dollar value of everything the vault holds, in units of the asset.
    /// @dev Reads PriceModule and reverts while a price is stale.
    function totalAssets() public view override(ERC4626, IERC4626) returns (uint256 total) {
        (uint256 priceAsset,) = priceModule.getPrice(asset());
        total = IERC20(asset()).balanceOf(address(this));
        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            total += _valueOf(_components[i].token, priceAsset);
        }
    }

    function _valueOf(address token, uint256 priceAsset) internal view returns (uint256) {
        uint256 balance = IERC20(token).balanceOf(address(this));
        if (balance == 0) return 0;
        (uint256 price,) = priceModule.getPrice(token);
        return balance.mulDivDown(price, priceAsset);
    }

    // =========================================================================
    // Deposit
    // =========================================================================

    /// @inheritdoc IERC4626
    /// @dev 1. the WUSDC comes in  2. it is swapped into the rate tokens by weight
    ///      3. shares are minted for the value that was added
    function deposit(uint256 assets, address receiver)
        public
        override(ERC4626, IERC4626)
        nonReentrant
        returns (uint256 shares)
    {
        shares = _depositFor(assets, receiver);
    }

    /// @inheritdoc IIndexVault
    function depositWithUpdate(uint256 assets, address receiver, uint256 minShares, bytes calldata priceUpdate)
        external
        nonReentrant
        returns (uint256 shares)
    {
        if (priceUpdate.length != 0) priceModule.update(priceUpdate);
        shares = _depositFor(assets, receiver);
        if (shares < minShares) revert Errors.Slippage();
    }

    function _depositFor(uint256 assets, address receiver) internal returns (uint256 shares) {
        if (assets == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        _accrueFee();

        uint256 valueBefore = totalAssets();
        uint256 supply = totalSupply();
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), assets);

        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            Component storage c = _components[i];
            uint256 part = assets.mulDivDown(c.targetBps, BPS);
            if (part == 0) continue;
            IERC20(asset()).forceApprove(address(swapPool), part);
            swapPool.swapExactIn(c.poolId, asset(), part, 0, address(this));
        }

        shares = (totalAssets() - valueBefore).mulDiv(supply + 1, valueBefore + 1, Math.Rounding.Floor);
        if (shares == 0) revert Errors.ZeroAmount();
        _mint(receiver, shares);
        emit Deposit(msg.sender, receiver, assets, shares);
    }

    /// @inheritdoc IERC4626
    /// @dev Simulates the swaps, so it already contains the swap fees.
    function previewDeposit(uint256 assets) public view override(ERC4626, IERC4626) returns (uint256) {
        (uint256 priceAsset,) = priceModule.getPrice(asset());
        uint256 added;
        uint256 spent;
        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            Component storage c = _components[i];
            uint256 part = assets.mulDivDown(c.targetBps, BPS);
            if (part == 0) continue;
            spent += part;
            (uint256 price,) = priceModule.getPrice(c.token);
            added += swapPool.quote(c.poolId, asset(), part).mulDivDown(price, priceAsset);
        }
        // rounding dust of the split stays in the vault as WUSDC
        added += assets - spent;
        return added.mulDiv(_supplyWithFee() + 1, totalAssets() + 1, Math.Rounding.Floor);
    }

    // =========================================================================
    // Redeem
    // =========================================================================

    /// @inheritdoc IERC4626
    /// @dev The same slice of every holding is sold and paid out in WUSDC.
    function redeem(uint256 shares, address receiver, address owner)
        public
        override(ERC4626, IERC4626)
        nonReentrant
        returns (uint256 assets)
    {
        assets = _redeemFor(shares, receiver, owner);
    }

    /// @inheritdoc IIndexVault
    function redeemWithUpdate(
        uint256 shares,
        address receiver,
        address owner,
        uint256 minAssets,
        bytes calldata priceUpdate
    ) external nonReentrant returns (uint256 assets) {
        if (priceUpdate.length != 0) priceModule.update(priceUpdate);
        assets = _redeemFor(shares, receiver, owner);
        if (assets < minAssets) revert Errors.Slippage();
    }

    function _redeemFor(uint256 shares, address receiver, address owner) internal returns (uint256 assets) {
        uint256 supply = _burnFor(shares, receiver, owner);

        assets = IERC20(asset()).balanceOf(address(this)).mulDivDown(shares, supply);
        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            Component storage c = _components[i];
            uint256 amount = IERC20(c.token).balanceOf(address(this)).mulDivDown(shares, supply);
            if (amount == 0) continue;
            IERC20(c.token).forceApprove(address(swapPool), amount);
            assets += swapPool.swapExactIn(c.poolId, c.token, amount, 0, address(this));
        }

        emit Withdraw(msg.sender, receiver, owner, assets, shares);
        IERC20(asset()).safeTransfer(receiver, assets);
    }

    /// @inheritdoc IIndexVault
    function redeemInKind(uint256 shares, address receiver, address owner) external nonReentrant {
        uint256 supply = _burnFor(shares, receiver, owner);

        uint256 idle = IERC20(asset()).balanceOf(address(this)).mulDivDown(shares, supply);
        emit Withdraw(msg.sender, receiver, owner, idle, shares);
        if (idle != 0) IERC20(asset()).safeTransfer(receiver, idle);

        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            address token = _components[i].token;
            uint256 amount = IERC20(token).balanceOf(address(this)).mulDivDown(shares, supply);
            if (amount != 0) IERC20(token).safeTransfer(receiver, amount);
        }
    }

    /// @dev Burns the shares and returns the supply they were a part of.
    function _burnFor(uint256 shares, address receiver, address owner) internal returns (uint256 supply) {
        if (shares == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        _accrueFee();
        if (msg.sender != owner) _spendAllowance(owner, msg.sender, shares);
        supply = totalSupply();
        _burn(owner, shares);
    }

    /// @inheritdoc IERC4626
    function previewRedeem(uint256 shares) public view override(ERC4626, IERC4626) returns (uint256 assets) {
        uint256 supply = _supplyWithFee();
        if (supply == 0) return 0;
        assets = IERC20(asset()).balanceOf(address(this)).mulDivDown(shares, supply);
        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            Component storage c = _components[i];
            uint256 amount = IERC20(c.token).balanceOf(address(this)).mulDivDown(shares, supply);
            if (amount != 0) assets += swapPool.quote(c.poolId, c.token, amount);
        }
    }

    // ---- mint and withdraw are off

    function maxMint(address) public pure override(ERC4626, IERC4626) returns (uint256) {
        return 0;
    }

    function maxWithdraw(address) public pure override(ERC4626, IERC4626) returns (uint256) {
        return 0;
    }

    // =========================================================================
    // Management fee
    // =========================================================================

    /// @dev Shares owed to the fee recipient for the time since the last accrual:
    /// supply x fee x dt / year.
    function _pendingFeeShares() internal view returns (uint256) {
        uint256 dt = block.timestamp - lastFeeAccrual;
        if (dt == 0 || managementFeeBps == 0) return 0;
        return totalSupply().mulDivDown(uint256(managementFeeBps) * dt, BPS * YEAR);
    }

    function _supplyWithFee() internal view returns (uint256) {
        return totalSupply() + _pendingFeeShares();
    }

    function _accrueFee() internal {
        uint256 feeShares = _pendingFeeShares();
        lastFeeAccrual = uint40(block.timestamp);
        if (feeShares == 0) return;
        _mint(feeRecipient, feeShares);
        emit Events.ManagementFeeAccrued(feeShares);
    }

    /// @dev The conversions of ERC-4626 count the fee shares that are owed but not minted yet.
    function _convertToShares(uint256 assets, Math.Rounding rounding) internal view override returns (uint256) {
        return assets.mulDiv(_supplyWithFee() + 1, totalAssets() + 1, rounding);
    }

    function _convertToAssets(uint256 shares, Math.Rounding rounding) internal view override returns (uint256) {
        return shares.mulDiv(totalAssets() + 1, _supplyWithFee() + 1, rounding);
    }

    // =========================================================================
    // Curator
    // =========================================================================

    /// @inheritdoc IIndexVault
    function rebalanceDue() public view returns (bool) {
        if (block.timestamp >= uint256(lastRebalance) + REBALANCE_PERIOD) return true;
        uint256 total = totalAssets();
        if (total == 0) return false;
        (uint256 priceAsset,) = priceModule.getPrice(asset());
        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            uint256 weight = _valueOf(_components[i].token, priceAsset).mulDivDown(BPS, total);
            uint256 target = _components[i].targetBps;
            if ((weight > target ? weight - target : target - weight) > DRIFT_BPS) return true;
        }
        return false;
    }

    /// @inheritdoc IIndexVault
    /// @dev minOuts[i] is the floor for the one swap component i takes part in: WUSDC
    /// received if it is sold, tokens received if it is bought.
    function rebalance(uint256[] calldata minOuts) external onlyRole(Roles.CURATOR) nonReentrant {
        uint256 n = _components.length;
        if (minOuts.length != n) revert Errors.InvalidParams();
        _accrueFee();
        if (!rebalanceDue()) revert Errors.RebalanceNotDue();

        uint256 total = totalAssets();
        lastRebalance = uint40(block.timestamp);
        emit Events.Rebalanced(total);

        (uint256[] memory shortfall, uint256 shortfallSum) = _sellSurplus(total, minOuts);
        _buyShortfall(shortfall, shortfallSum, minOuts);
    }

    /// @dev Step 1: sells everything that is above its target. Returns how far below
    /// its target every other component is, in units of the asset.
    function _sellSurplus(uint256 total, uint256[] calldata minOuts)
        internal
        returns (uint256[] memory shortfall, uint256 shortfallSum)
    {
        (uint256 priceAsset,) = priceModule.getPrice(asset());
        uint256 n = _components.length;
        shortfall = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            Component storage c = _components[i];
            uint256 value = _valueOf(c.token, priceAsset);
            uint256 target = total.mulDivDown(c.targetBps, BPS);
            if (value <= target) {
                shortfall[i] = target - value;
                shortfallSum += shortfall[i];
                continue;
            }
            _sell(c, value - target, priceAsset, minOuts[i]);
        }
    }

    /// @dev Sells `surplus` worth of a component, measured in units of the asset.
    function _sell(Component storage c, uint256 surplus, uint256 priceAsset, uint256 minOut) internal {
        (uint256 price,) = priceModule.getPrice(c.token);
        uint256 amount = surplus.mulDivDown(priceAsset, price);
        if (amount == 0) return;
        IERC20(c.token).forceApprove(address(swapPool), amount);
        swapPool.swapExactIn(c.poolId, c.token, amount, minOut, address(this));
    }

    /// @dev Step 2: spends the WUSDC on what is below its target, in proportion to how far below.
    function _buyShortfall(uint256[] memory shortfall, uint256 shortfallSum, uint256[] calldata minOuts) internal {
        uint256 idle = IERC20(asset()).balanceOf(address(this));
        if (shortfallSum == 0 || idle == 0) return;
        uint256 budget = MathLib.min(idle, shortfallSum);
        uint256 n = shortfall.length;
        for (uint256 i; i < n; ++i) {
            if (shortfall[i] == 0) continue;
            uint256 spend = budget.mulDivDown(shortfall[i], shortfallSum);
            if (spend == 0) continue;
            IERC20(asset()).forceApprove(address(swapPool), spend);
            swapPool.swapExactIn(_components[i].poolId, asset(), spend, minOuts[i], address(this));
        }
    }

    /// @inheritdoc IIndexVault
    function setWeights(uint16[] calldata targetBps) external onlyRole(Roles.CURATOR) {
        _checkWeights(targetBps);
        _pendingBps = targetBps;
        weightsEffectiveAt = uint40(block.timestamp + WEIGHT_DELAY);
        emit Events.WeightsProposed(targetBps, weightsEffectiveAt);
    }

    /// @inheritdoc IIndexVault
    /// @dev Open to anyone once the 48 hours are over. Applying does not trade: the next
    /// rebalance does, and it becomes due as soon as a weight is five points off.
    function applyWeights() external {
        uint256 n = _pendingBps.length;
        if (n == 0 || block.timestamp < weightsEffectiveAt) revert Errors.WeightsNotReady();
        // a component added after the proposal makes it invalid
        if (n != _components.length) revert Errors.InvalidWeights();
        for (uint256 i; i < n; ++i) {
            _components[i].targetBps = _pendingBps[i];
        }
        emit Events.WeightsApplied(_pendingBps);
        delete _pendingBps;
        weightsEffectiveAt = 0;
    }

    /// @inheritdoc IIndexVault
    function cancelWeights() external onlyRole(Roles.CURATOR) {
        delete _pendingBps;
        weightsEffectiveAt = 0;
        emit Events.WeightsCancelled();
    }

    /// @inheritdoc IIndexVault
    function addComponent(address token) external onlyRole(Roles.CURATOR) {
        _addComponent(token);
    }

    // =========================================================================
    // Views
    // =========================================================================

    /// @inheritdoc IIndexVault
    function components() external view returns (Component[] memory) {
        return _components;
    }

    /// @inheritdoc IIndexVault
    function pendingWeights() external view returns (uint16[] memory targetBps, uint40 effectiveAt) {
        return (_pendingBps, weightsEffectiveAt);
    }

    // =========================================================================
    // Internals
    // =========================================================================

    /// @dev A component has to be a registered rate token with a pool against the asset.
    function _addComponent(address token) internal {
        Asset memory a = registry.assets(token);
        if (a.issuer == address(0)) revert Errors.AssetNotListed(token);
        if (a.isFunding || token == asset()) revert Errors.InvalidParams();
        uint256 n = _components.length;
        for (uint256 i; i < n; ++i) {
            if (_components[i].token == token) revert Errors.AssetExists(token);
        }
        bytes32 poolId = swapPool.poolId(token, asset());
        Pool memory p = swapPool.pools(poolId);
        if (p.base != token) revert Errors.PoolNotFound(poolId);

        _components.push(Component({token: token, poolId: poolId, targetBps: 0}));
        emit Events.ComponentAdded(token, poolId);
    }

    /// @dev The weights add up to 100% and no currency is above 40%.
    function _checkWeights(uint16[] memory targetBps) internal view {
        uint256 n = _components.length;
        if (targetBps.length != n) revert Errors.InvalidWeights();
        uint256 sum;
        for (uint256 i; i < n; ++i) {
            sum += targetBps[i];
            bytes3 currency = registry.assets(_components[i].token).currency;
            uint256 perCurrency;
            for (uint256 j; j < n; ++j) {
                if (registry.assets(_components[j].token).currency == currency) perCurrency += targetBps[j];
            }
            if (perCurrency > MAX_CURRENCY_BPS) revert Errors.InvalidWeights();
        }
        if (sum != BPS) revert Errors.InvalidWeights();
    }
}
