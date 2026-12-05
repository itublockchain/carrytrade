// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {RegistryAuth} from "./base/RegistryAuth.sol";
import {IGuaranteeVault} from "./interfaces/IGuaranteeVault.sol";
import {IFlashReceiver, IMarketEngine, MarketConfig, MarketState, Position} from "./interfaces/IMarketEngine.sol";
import {IPriceModule} from "./interfaces/IPriceModule.sol";
import {IRateModel} from "./interfaces/IRateModel.sol";
import {IRegistry} from "./interfaces/IRegistry.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {MathLib} from "./libraries/MathLib.sol";
import {Roles} from "./libraries/Roles.sol";
import {SharesLib} from "./libraries/SharesLib.sol";

/// @title MarketEngine
/// @notice The heart of the system. Every market lives inside this one contract as an
/// entry of a mapping: one collateral token against one debt token, isolated from every
/// other market. All collateral and all lending pools sit here, so there is a single
/// place to audit and to protect.
/// @dev Rules that hold for every function:
///  - State changing functions accrue interest first.
///  - Functions that need a price read the one stored in PriceModule and revert if it
///    is stale. Refreshing it is the caller's job.
///  - Debt and supply are stored as shares. Accruing interest is one write no matter
///    how many users a market has.
///  - Every rounding favours the protocol.
///  - repay, supplyCollateral, withdraw and liquidate work while a market is paused.
///    No role can close an operation that lowers a user's risk.
contract MarketEngine is IMarketEngine, RegistryAuth, ReentrancyGuard {
    using MathLib for uint256;
    using SharesLib for uint256;
    using SafeCast for uint256;
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = MathLib.WAD;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;
    /// @notice A fifth of the protocol's interest fee and of every liquidation premium
    /// goes to the insurance fund, once a GuaranteeVault is connected.
    uint256 public constant INSURANCE_SHARE_BPS = 2000;

    /// @inheritdoc IMarketEngine
    IPriceModule public immutable priceModule;
    /// @inheritdoc IMarketEngine
    address public feeRecipient;
    /// @inheritdoc IMarketEngine
    address public guaranteeVault;

    mapping(bytes32 => MarketConfig) internal _config;
    mapping(bytes32 => MarketState) internal _state;
    mapping(bytes32 => mapping(address => Position)) internal _position;
    /// @inheritdoc IMarketEngine
    mapping(address => mapping(address => bool)) public isOperator;
    bytes32[] internal _marketIds;

    constructor(IPriceModule priceModule_, IRegistry registry_, address feeRecipient_) RegistryAuth(registry_) {
        if (address(priceModule_) == address(0) || feeRecipient_ == address(0)) revert Errors.ZeroAddress();
        priceModule = priceModule_;
        feeRecipient = feeRecipient_;
        emit Events.FeeRecipientSet(feeRecipient_);
    }

    // =========================================================================
    // Administration
    // =========================================================================

    /// @inheritdoc IMarketEngine
    /// @dev Opening a market is a function call, not a deployment. On a chain with a
    /// contract deployer allow list that matters.
    function createMarket(MarketConfig calldata cfg) external onlyRole(Roles.CURATOR) returns (bytes32 id) {
        if (cfg.collateral == cfg.debt || cfg.rateModel == address(0)) revert Errors.InvalidRiskParams();
        if (!registry.isListed(cfg.collateral)) revert Errors.AssetNotListed(cfg.collateral);
        if (!registry.isListed(cfg.debt)) revert Errors.AssetNotListed(cfg.debt);
        _checkRiskParams(cfg.ltv, cfg.lltv, cfg.liqBonus);
        if (cfg.closeFactor == 0 || cfg.closeFactor > WAD || cfg.weekendHaircut > cfg.ltv || cfg.protocolFeeBps > BPS) {
            revert Errors.InvalidRiskParams();
        }
        // A permissioned token cannot be given an open market.
        if (registry.assets(cfg.collateral).permissioned && !cfg.permissioned) revert Errors.InvalidRiskParams();

        id = marketId(cfg.collateral, cfg.debt);
        if (_config[id].collateral != address(0)) revert Errors.MarketExists(id);

        _config[id] = cfg;
        _state[id].lastAccrual = uint40(block.timestamp);
        _marketIds.push(id);

        emit Events.MarketCreated(id, cfg.collateral, cfg.debt);
        emit Events.RiskParamsSet(id, cfg.ltv, cfg.lltv, cfg.liqBonus, cfg.borrowCap);
    }

    /// @inheritdoc IMarketEngine
    function setRiskParams(bytes32 id, uint64 ltv, uint64 lltv, uint64 liqBonus, uint128 borrowCap)
        external
        onlyRole(Roles.CURATOR)
    {
        MarketConfig storage c = _market(id);
        _checkRiskParams(ltv, lltv, liqBonus);
        if (c.weekendHaircut > ltv) revert Errors.InvalidRiskParams();
        c.ltv = ltv;
        c.lltv = lltv;
        c.liqBonus = liqBonus;
        c.borrowCap = borrowCap;
        emit Events.RiskParamsSet(id, ltv, lltv, liqBonus, borrowCap);
    }

    /// @inheritdoc IMarketEngine
    function setPaused(bytes32 id, bool paused) external {
        _checkPauser(paused);
        _market(id).paused = paused;
        emit Events.MarketPausedSet(id, paused);
    }

    /// @inheritdoc IMarketEngine
    /// @dev Fee shares of interest that has not been accrued yet go to the new recipient.
    function setFeeRecipient(address newFeeRecipient) external onlyRole(Roles.OWNER) {
        if (newFeeRecipient == address(0)) revert Errors.ZeroAddress();
        feeRecipient = newFeeRecipient;
        emit Events.FeeRecipientSet(newFeeRecipient);
    }

    /// @inheritdoc IMarketEngine
    function setGuaranteeVault(address vault) external onlyRole(Roles.OWNER) {
        guaranteeVault = vault;
        emit Events.GuaranteeVaultSet(vault);
    }

    // =========================================================================
    // Interest
    // =========================================================================

    /// @inheritdoc IMarketEngine
    function accrue(bytes32 id) external nonReentrant {
        _accrue(id, _market(id), _state[id]);
    }

    // =========================================================================
    // Lenders
    // =========================================================================

    /// @inheritdoc IMarketEngine
    function supply(bytes32 id, uint256 assets, address onBehalf) external nonReentrant returns (uint256 shares) {
        MarketConfig storage c = _market(id);
        MarketState storage s = _state[id];
        if (assets == 0) revert Errors.ZeroAmount();
        if (onBehalf == address(0)) revert Errors.ZeroAddress();
        _accrue(id, c, s);

        shares = assets.toSharesDown(s.totalSupplyAssets, s.totalSupplyShares);
        _position[id][onBehalf].supplyShares += shares.toUint128();
        s.totalSupplyShares += shares.toUint128();
        s.totalSupplyAssets += assets.toUint128();

        emit Events.Supply(id, msg.sender, onBehalf, assets, shares);
        IERC20(c.debt).safeTransferFrom(msg.sender, address(this), assets);
    }

    /// @inheritdoc IMarketEngine
    /// @dev Not bounded by health, bounded by liquidity: what is lent out cannot be withdrawn.
    function withdraw(bytes32 id, uint256 shares, address onBehalf, address receiver)
        external
        nonReentrant
        returns (uint256 assets)
    {
        MarketConfig storage c = _market(id);
        MarketState storage s = _state[id];
        if (shares == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        _checkAuthorized(onBehalf);
        _accrue(id, c, s);

        assets = shares.toAssetsDown(s.totalSupplyAssets, s.totalSupplyShares);
        _position[id][onBehalf].supplyShares -= shares.toUint128();
        s.totalSupplyShares -= shares.toUint128();
        s.totalSupplyAssets -= assets.toUint128();
        if (s.totalBorrowAssets > s.totalSupplyAssets) revert Errors.InsufficientLiquidity();

        emit Events.Withdraw(id, msg.sender, onBehalf, receiver, assets, shares);
        IERC20(c.debt).safeTransfer(receiver, assets);
    }

    // =========================================================================
    // Borrowers
    // =========================================================================

    /// @inheritdoc IMarketEngine
    function supplyCollateral(bytes32 id, uint256 amount, address onBehalf) external nonReentrant {
        MarketConfig storage c = _market(id);
        if (amount == 0) revert Errors.ZeroAmount();
        if (onBehalf == address(0)) revert Errors.ZeroAddress();
        if (c.permissioned && !registry.isAllowed(c.collateral, onBehalf)) revert Errors.NotAllowed(onBehalf);
        _accrue(id, c, _state[id]);

        _position[id][onBehalf].collateral += amount.toUint128();
        _state[id].totalCollateral += amount.toUint128();

        emit Events.SupplyCollateral(id, msg.sender, onBehalf, amount);
        IERC20(c.collateral).safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @inheritdoc IMarketEngine
    /// @dev A position without debt needs no price, its collateral can always leave.
    function withdrawCollateral(bytes32 id, uint256 amount, address onBehalf, address receiver) external nonReentrant {
        MarketConfig storage c = _market(id);
        MarketState storage s = _state[id];
        if (amount == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        _checkAuthorized(onBehalf);
        _accrue(id, c, s);

        Position storage p = _position[id][onBehalf];
        p.collateral -= amount.toUint128();
        s.totalCollateral -= amount.toUint128();
        _requireWithinLtv(c, s, p);

        emit Events.WithdrawCollateral(id, msg.sender, onBehalf, receiver, amount);
        IERC20(c.collateral).safeTransfer(receiver, amount);
    }

    /// @inheritdoc IMarketEngine
    function borrow(bytes32 id, uint256 assets, address onBehalf, address receiver)
        external
        nonReentrant
        returns (uint256 shares)
    {
        MarketConfig storage c = _market(id);
        MarketState storage s = _state[id];
        if (assets == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        if (c.paused) revert Errors.MarketPaused(id);
        _checkAuthorized(onBehalf);
        if (c.permissioned && !registry.isAllowed(c.collateral, onBehalf)) revert Errors.NotAllowed(onBehalf);
        _accrue(id, c, s);

        shares = assets.toSharesUp(s.totalBorrowAssets, s.totalBorrowShares);
        Position storage p = _position[id][onBehalf];
        p.borrowShares += shares.toUint128();
        s.totalBorrowShares += shares.toUint128();
        s.totalBorrowAssets += assets.toUint128();

        if (s.totalBorrowAssets > c.borrowCap) revert Errors.BorrowCapExceeded();
        if (s.totalBorrowAssets > s.totalSupplyAssets) revert Errors.InsufficientLiquidity();
        _requireWithinLtv(c, s, p);

        emit Events.Borrow(id, msg.sender, onBehalf, receiver, assets, shares);
        IERC20(c.debt).safeTransfer(receiver, assets);
    }

    /// @inheritdoc IMarketEngine
    function repay(bytes32 id, uint256 shares, address onBehalf) external nonReentrant returns (uint256 assets) {
        MarketConfig storage c = _market(id);
        MarketState storage s = _state[id];
        _accrue(id, c, s);

        Position storage p = _position[id][onBehalf];
        if (shares > p.borrowShares) shares = p.borrowShares;
        if (shares == 0) revert Errors.ZeroAmount();

        assets = shares.toAssetsUp(s.totalBorrowAssets, s.totalBorrowShares);
        p.borrowShares -= uint128(shares);
        s.totalBorrowShares -= uint128(shares);
        // assets is rounded up and can exceed the total by a wei
        s.totalBorrowAssets = uint128(MathLib.zeroFloorSub(s.totalBorrowAssets, assets));

        emit Events.Repay(id, msg.sender, onBehalf, assets, shares);
        IERC20(c.debt).safeTransferFrom(msg.sender, address(this), assets);
    }

    // =========================================================================
    // Liquidation
    // =========================================================================

    /// @inheritdoc IMarketEngine
    /// @dev Steps:
    ///  1. Refresh the price with the payload, accrue interest.
    ///  2. Revert with Healthy if the position is healthy.
    ///  3. Cap the repayment at debt x closeFactor.
    ///  4. seize = repay x priceDebt / priceCollateral x (1 + liqBonus).
    ///  5. If the position holds less than that, take all of it and shrink the repayment.
    ///  6. Clear the debt shares, move the tokens.
    ///  7. If the collateral is gone and debt remains, write the rest off from both
    ///     totals. That spreads the loss over the lenders of this market, pro rata,
    ///     and it stops there. The next release asks GuaranteeVault first.
    function liquidate(bytes32 id, address borrower, uint256 repayAssets, bytes calldata priceUpdate)
        external
        nonReentrant
        returns (uint256 seized, uint256 repaid)
    {
        MarketConfig storage c = _market(id);
        MarketState storage s = _state[id];
        if (repayAssets == 0) revert Errors.ZeroAmount();
        // The liquidator ends up holding the collateral token.
        if (c.permissioned && !registry.isAllowed(c.collateral, msg.sender)) revert Errors.NotAllowed(msg.sender);

        if (priceUpdate.length != 0) priceModule.update(priceUpdate);
        _accrue(id, c, s);

        Position storage p = _position[id][borrower];
        (seized, repaid) = _liquidationAmounts(c, s, p, repayAssets);
        if (repaid == 0) revert Errors.ZeroAmount();

        uint256 shares = MathLib.min(repaid.toSharesDown(s.totalBorrowAssets, s.totalBorrowShares), p.borrowShares);
        p.borrowShares -= uint128(shares);
        s.totalBorrowShares -= uint128(shares);
        s.totalBorrowAssets = uint128(MathLib.zeroFloorSub(s.totalBorrowAssets, repaid));
        p.collateral -= uint128(seized);
        s.totalCollateral -= uint128(seized);

        emit Events.Liquidate(id, msg.sender, borrower, repaid, seized);

        address vault = guaranteeVault;
        if (p.collateral == 0 && p.borrowShares != 0) _writeOff(id, c.debt, s, p, borrower, vault);

        IERC20(c.debt).safeTransferFrom(msg.sender, address(this), repaid);
        if (vault != address(0)) _payInsuranceShare(c, repaid, vault);
        IERC20(c.collateral).safeTransfer(msg.sender, seized);
    }

    /// @dev Step 7. The insurance fund is asked first. Only what it cannot pay is taken
    /// from the supply total, which is how the loss reaches the lenders of this market.
    function _writeOff(
        bytes32 id,
        address debt,
        MarketState storage s,
        Position storage p,
        address borrower,
        address vault
    ) internal {
        uint256 badDebt = MathLib.min(
            uint256(p.borrowShares).toAssetsUp(s.totalBorrowAssets, s.totalBorrowShares), s.totalBorrowAssets
        );
        // The whole loss is written off first. What the fund pays is added back after
        // its call returns, so the books are on the safe side while the vault runs.
        s.totalBorrowAssets -= uint128(badDebt);
        s.totalSupplyAssets -= uint128(badDebt);
        s.totalBorrowShares -= p.borrowShares;
        p.borrowShares = 0;

        uint256 covered = vault == address(0) ? 0 : _cover(id, debt, badDebt, vault);
        if (covered != 0) {
            s.totalSupplyAssets += uint128(covered);
            emit Events.BadDebtCovered(id, borrower, covered);
        }
        if (covered != badDebt) emit Events.BadDebt(id, borrower, badDebt - covered);
    }

    /// @dev Counts what actually arrived. A vault that fails must not be able to stop
    /// liquidations, so its failure means nothing was covered.
    function _cover(bytes32 id, address debt, uint256 badDebt, address vault) internal returns (uint256 covered) {
        uint256 balanceBefore = IERC20(debt).balanceOf(address(this));
        try IGuaranteeVault(vault).coverBadDebt(id, badDebt) {} catch {}
        covered = MathLib.min(IERC20(debt).balanceOf(address(this)) - balanceBefore, badDebt);
    }

    /// @dev A fifth of the premium, paid by the liquidator in the debt token on top of
    /// the repayment. With an 8% bonus the liquidator keeps 6.4%.
    function _payInsuranceShare(MarketConfig storage c, uint256 repaid, address vault) internal {
        uint256 share = repaid.mulDivDown(c.liqBonus, WAD).mulDivDown(INSURANCE_SHARE_BPS, BPS);
        if (share == 0) return;
        IERC20(c.debt).safeTransferFrom(msg.sender, vault, share);
        try IGuaranteeVault(vault).onInsuranceReceived(c.debt, share) {} catch {}
    }

    // =========================================================================
    // Flash and operators
    // =========================================================================

    /// @inheritdoc IMarketEngine
    /// @dev Deliberately not behind the reentrancy lock: CarryRouter supplies collateral
    /// and borrows from inside the callback. flash itself touches no market state, and
    /// every function that does is locked on its own.
    function flash(address token, uint256 amount, bytes calldata data) external {
        if (amount == 0) revert Errors.ZeroAmount();

        IERC20(token).safeTransfer(msg.sender, amount);
        emit Events.Flash(msg.sender, token, amount);
        IFlashReceiver(msg.sender).onFlash(token, amount, data);

        // The engine pulls the loan back itself. Comparing balances would be wrong here:
        // the callback may legitimately borrow or withdraw the same token.
        try IERC20(token).transferFrom(msg.sender, address(this), amount) returns (bool ok) {
            if (!ok) revert Errors.FlashNotRepaid();
        } catch {
            revert Errors.FlashNotRepaid();
        }
    }

    /// @inheritdoc IMarketEngine
    /// @dev Only looked at by the three functions that take value out: withdraw,
    /// withdrawCollateral and borrow.
    function setOperator(address operator, bool approved) external {
        isOperator[msg.sender][operator] = approved;
        emit Events.OperatorSet(msg.sender, operator, approved);
    }

    // =========================================================================
    // Views
    // =========================================================================

    /// @inheritdoc IMarketEngine
    /// @dev Uses PriceModule.peek, so it answers even while a price is stale.
    function healthFactor(bytes32 id, address user) external view returns (uint256) {
        MarketConfig storage c = _market(id);
        MarketState storage s = _state[id];
        Position storage p = _position[id][user];
        if (p.borrowShares == 0) return type(uint256).max;

        (,, uint256 borrowAssets,,,) = _previewAccrue(c, s);
        (uint256 priceCollateral,,,) = priceModule.peek(c.collateral);
        (uint256 priceDebt,,,) = priceModule.peek(c.debt);
        uint256 debtValue =
            uint256(p.borrowShares).toAssetsUp(borrowAssets, s.totalBorrowShares).mulDivUp(priceDebt, WAD);
        if (debtValue == 0) return type(uint256).max;
        return uint256(p.collateral).mulDivDown(priceCollateral, WAD).mulDivDown(c.lltv, debtValue);
    }

    /// @inheritdoc IMarketEngine
    function borrowBalance(bytes32 id, address user) external view returns (uint256) {
        MarketState storage s = _state[id];
        (,, uint256 borrowAssets,,,) = _previewAccrue(_market(id), s);
        return uint256(_position[id][user].borrowShares).toAssetsUp(borrowAssets, s.totalBorrowShares);
    }

    /// @inheritdoc IMarketEngine
    function supplyBalance(bytes32 id, address user) external view returns (uint256) {
        (uint256 supplyAssets, uint256 supplyShares,,,,) = _previewAccrue(_market(id), _state[id]);
        return uint256(_position[id][user].supplyShares).toAssetsDown(supplyAssets, supplyShares);
    }

    /// @inheritdoc IMarketEngine
    function config(bytes32 id) external view returns (MarketConfig memory) {
        return _config[id];
    }

    /// @inheritdoc IMarketEngine
    function state(bytes32 id) external view returns (MarketState memory) {
        return _state[id];
    }

    /// @inheritdoc IMarketEngine
    function position(bytes32 id, address user) external view returns (Position memory) {
        return _position[id][user];
    }

    /// @inheritdoc IMarketEngine
    function marketId(address collateral, address debt) public pure returns (bytes32) {
        return keccak256(abi.encode(collateral, debt));
    }

    /// @inheritdoc IMarketEngine
    function allMarkets() external view returns (bytes32[] memory) {
        return _marketIds;
    }

    // =========================================================================
    // Internals
    // =========================================================================

    function _market(bytes32 id) internal view returns (MarketConfig storage c) {
        c = _config[id];
        if (c.collateral == address(0)) revert Errors.MarketNotFound(id);
    }

    function _checkAuthorized(address onBehalf) internal view {
        if (msg.sender != onBehalf && !isOperator[onBehalf][msg.sender]) revert Errors.NotAuthorized();
    }

    /// @dev ltv < lltv < 1, and lltv x (1 + liqBonus) <= 1. The last one guarantees that
    /// liquidating a position that just turned unhealthy improves its health.
    function _checkRiskParams(uint64 ltv, uint64 lltv, uint64 liqBonus) internal pure {
        if (ltv == 0 || ltv >= lltv || lltv >= WAD) revert Errors.InvalidRiskParams();
        if (uint256(lltv) * (WAD + liqBonus) > WAD * WAD) revert Errors.InvalidRiskParams();
    }

    /// @dev Simple interest for the time since the last accrual. The contract is called
    /// often, so the result converges to compound interest without exponentiation.
    ///  1. dt = now - lastAccrual
    ///  2. util = totalBorrowAssets / totalSupplyAssets
    ///  3. rate = rateModel.borrowRate(util)
    ///  4. interest = totalBorrowAssets x rate x dt / 365 days
    ///  5. interest is added to both totals
    ///  6. fee = interest x protocolFeeBps / 10000, paid by minting supply shares
    function _previewAccrue(MarketConfig storage c, MarketState storage s)
        internal
        view
        returns (
            uint256 supplyAssets,
            uint256 supplyShares,
            uint256 borrowAssets,
            uint256 rate,
            uint256 interest,
            uint256 feeShares
        )
    {
        supplyAssets = s.totalSupplyAssets;
        supplyShares = s.totalSupplyShares;
        borrowAssets = s.totalBorrowAssets;

        uint256 dt = block.timestamp - s.lastAccrual;
        if (dt == 0) return (supplyAssets, supplyShares, borrowAssets, 0, 0, 0);

        uint256 utilization = supplyAssets == 0 ? 0 : borrowAssets.mulDivDown(WAD, supplyAssets);
        rate = IRateModel(c.rateModel).borrowRate(utilization);
        interest = borrowAssets.mulDivDown(rate * dt, YEAR * WAD);
        if (interest == 0) return (supplyAssets, supplyShares, borrowAssets, rate, 0, 0);

        borrowAssets += interest;
        supplyAssets += interest;
        uint256 fee = interest.mulDivDown(c.protocolFeeBps, BPS);
        if (fee != 0) {
            feeShares = fee.toSharesDown(supplyAssets - fee, supplyShares);
            supplyShares += feeShares;
        }
    }

    function _accrue(bytes32 id, MarketConfig storage c, MarketState storage s) internal {
        if (block.timestamp == s.lastAccrual) return;
        (
            uint256 supplyAssets,
            uint256 supplyShares,
            uint256 borrowAssets,
            uint256 rate,
            uint256 interest,
            uint256 feeShares
        ) = _previewAccrue(c, s);

        s.lastAccrual = uint40(block.timestamp);
        if (interest != 0) {
            s.totalSupplyAssets = supplyAssets.toUint128();
            s.totalBorrowAssets = borrowAssets.toUint128();
            if (feeShares != 0) {
                s.totalSupplyShares = supplyShares.toUint128();
                address vault = guaranteeVault;
                uint256 toVault = vault == address(0) ? 0 : feeShares.mulDivDown(INSURANCE_SHARE_BPS, BPS);
                if (toVault != 0) _position[id][vault].supplyShares += toVault.toUint128();
                _position[id][feeRecipient].supplyShares += (feeShares - toVault).toUint128();
            }
        }
        emit Events.Accrue(id, rate, interest, feeShares);
    }

    /// @dev Collateral is valued rounding down, debt rounding up.
    function _values(MarketConfig storage c, MarketState storage s, Position storage p)
        internal
        view
        returns (uint256 collateralValue, uint256 debtValue, uint256 priceCollateral, uint256 priceDebt, bool offHours)
    {
        bool offCollateral;
        bool offDebt;
        (priceCollateral, offCollateral) = priceModule.getPrice(c.collateral);
        (priceDebt, offDebt) = priceModule.getPrice(c.debt);
        offHours = offCollateral || offDebt;
        collateralValue = uint256(p.collateral).mulDivDown(priceCollateral, WAD);
        debtValue =
            uint256(p.borrowShares).toAssetsUp(s.totalBorrowAssets, s.totalBorrowShares).mulDivUp(priceDebt, WAD);
    }

    /// @dev Limit for borrow and withdrawCollateral. While an FX feed is on its
    /// off-hours source the ceiling drops by weekendHaircut. The liquidation threshold
    /// does not move, existing positions are left alone.
    function _requireWithinLtv(MarketConfig storage c, MarketState storage s, Position storage p) internal view {
        if (p.borrowShares == 0) return;
        (uint256 collateralValue, uint256 debtValue,,, bool offHours) = _values(c, s, p);
        uint256 ltv = offHours ? c.ltv - c.weekendHaircut : c.ltv;
        if (collateralValue.mulDivDown(ltv, WAD) < debtValue) revert Errors.Unhealthy();
    }

    function _liquidationAmounts(MarketConfig storage c, MarketState storage s, Position storage p, uint256 repayAssets)
        internal
        view
        returns (uint256 seized, uint256 repaid)
    {
        (uint256 collateralValue, uint256 debtValue, uint256 priceCollateral, uint256 priceDebt,) = _values(c, s, p);
        if (collateralValue.mulDivDown(c.lltv, WAD) >= debtValue) revert Errors.Healthy();

        uint256 debt = uint256(p.borrowShares).toAssetsUp(s.totalBorrowAssets, s.totalBorrowShares);
        repaid = MathLib.min(repayAssets, debt.mulDivDown(c.closeFactor, WAD));
        seized = repaid.mulDivDown(priceDebt, priceCollateral).mulDivDown(WAD + c.liqBonus, WAD);
        if (seized > p.collateral) {
            seized = p.collateral;
            repaid = MathLib.min(repaid, seized.mulDivUp(priceCollateral, priceDebt).mulDivUp(WAD, WAD + c.liqBonus));
        }
    }
}
