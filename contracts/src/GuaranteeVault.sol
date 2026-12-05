// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {RegistryAuth} from "./base/RegistryAuth.sol";
import {Bond, Claim, ClaimStatus, IGuaranteeVault} from "./interfaces/IGuaranteeVault.sol";
import {IMarketEngine} from "./interfaces/IMarketEngine.sol";
import {IRegistry} from "./interfaces/IRegistry.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {MathLib} from "./libraries/MathLib.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title GuaranteeVault
/// @notice The two pots of the guarantee layer.
///
/// Issuer bonds. An issuer that validates the chain stands behind the token it mints
/// with a stablecoin bond: 5% of its mint cap, at least 50 thousand dollar. A bond
/// leaves 30 days after an exit request, so a shortfall that surfaces in that time can
/// still be taken from it. A claim against a bond is raised by governance or by the
/// reserve proof auditor and can be executed by anyone once the 7 day dispute window
/// has passed. Avalanche has no built in slashing: this contract is the rule.
///
/// Insurance fund. One balance per funding unit. It receives a fifth of the protocol's
/// interest fee, a fifth of every liquidation premium, and whatever is cut from bonds.
/// MarketEngine asks it to cover bad debt before the loss reaches the lenders.
///
/// Loss order: liquidation, insurance fund, issuer bond, and only then the lenders of
/// the one isolated market.
contract GuaranteeVault is IGuaranteeVault, RegistryAuth, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    uint256 public constant EXIT_DELAY = 30 days;
    uint256 public constant DISPUTE_WINDOW = 7 days;
    /// @dev 5% of the mint cap.
    uint256 public constant BOND_BPS = 500;
    /// @dev 50 thousand dollar, in the 18 decimals of the bond token.
    uint256 public constant MIN_BOND = 50_000e18;

    IMarketEngine public immutable engine;
    /// @notice Stablecoin the bonds are posted in. WUSDC.
    IERC20 public immutable bondToken;

    mapping(address => Bond) internal _bonds;
    /// @inheritdoc IGuaranteeVault
    mapping(address => uint256) public insurance;
    /// @inheritdoc IGuaranteeVault
    mapping(address => uint256) public openClaims;
    Claim[] internal _claims;

    constructor(IMarketEngine engine_, IRegistry registry_, IERC20 bondToken_) RegistryAuth(registry_) {
        if (address(engine_) == address(0) || address(bondToken_) == address(0)) revert Errors.ZeroAddress();
        engine = engine_;
        bondToken = bondToken_;
    }

    modifier onlyEngine() {
        if (msg.sender != address(engine)) revert Errors.NotAuthorized();
        _;
    }

    // =========================================================================
    // Bonds
    // =========================================================================

    /// @inheritdoc IGuaranteeVault
    function depositBond(uint256 amount) external nonReentrant {
        if (amount == 0) revert Errors.ZeroAmount();
        _bonds[msg.sender].amount += amount.toUint128();
        emit Events.BondDeposited(msg.sender, amount);
        bondToken.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @inheritdoc IGuaranteeVault
    function requestExit() external {
        Bond storage b = _bonds[msg.sender];
        if (b.amount == 0) revert Errors.ZeroAmount();
        b.exitRequestedAt = uint40(block.timestamp);
        emit Events.BondExitRequested(msg.sender, block.timestamp + EXIT_DELAY);
    }

    /// @inheritdoc IGuaranteeVault
    function cancelExit() external {
        _bonds[msg.sender].exitRequestedAt = 0;
        emit Events.BondExitCancelled(msg.sender);
    }

    /// @inheritdoc IGuaranteeVault
    function withdrawBond(uint256 amount, address receiver) external nonReentrant {
        if (amount == 0) revert Errors.ZeroAmount();
        if (receiver == address(0)) revert Errors.ZeroAddress();
        if (openClaims[msg.sender] != 0) revert Errors.OpenClaims();

        Bond storage b = _bonds[msg.sender];
        bool exited = b.exitRequestedAt != 0 && block.timestamp >= uint256(b.exitRequestedAt) + EXIT_DELAY;
        uint256 available = exited ? b.amount : MathLib.zeroFloorSub(b.amount, b.required);
        if (amount > available) revert Errors.BondLocked();

        b.amount -= uint128(amount);
        emit Events.BondWithdrawn(msg.sender, receiver, amount);
        bondToken.safeTransfer(receiver, amount);
    }

    /// @inheritdoc IGuaranteeVault
    /// @dev Raised before an issuer's mint cap is raised: more cap, more bond first.
    function setRequired(address issuer, uint128 required) external onlyRole(Roles.CURATOR) {
        if (issuer == address(0)) revert Errors.ZeroAddress();
        _bonds[issuer].required = required;
        emit Events.BondRequiredSet(issuer, required);
    }

    // =========================================================================
    // Insurance fund
    // =========================================================================

    /// @inheritdoc IGuaranteeVault
    function fund(address token, uint256 amount) external nonReentrant {
        if (amount == 0) revert Errors.ZeroAmount();
        insurance[token] += amount;
        emit Events.InsuranceFunded(token, msg.sender, amount);
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @inheritdoc IGuaranteeVault
    /// @dev The engine pays the vault's share of the interest fee in supply shares of
    /// the market. They only become money that can cover bad debt once withdrawn, and
    /// that cannot happen inside a liquidation, so anyone may do it at any time.
    /// Limited by what the market has idle: pass fewer shares if the pool is lent out.
    function harvest(bytes32 marketId, uint256 maxShares) external nonReentrant returns (uint256 assets) {
        uint256 shares = MathLib.min(maxShares, engine.position(marketId, address(this)).supplyShares);
        if (shares == 0) revert Errors.ZeroAmount();
        address token = engine.config(marketId).debt;
        assets = engine.withdraw(marketId, shares, address(this), address(this));
        insurance[token] += assets;
        emit Events.InsuranceFunded(token, address(engine), assets);
    }

    /// @inheritdoc IGuaranteeVault
    function coverBadDebt(bytes32 marketId, uint256 amount) external onlyEngine returns (uint256 covered) {
        address token = engine.config(marketId).debt;
        covered = MathLib.min(amount, insurance[token]);
        if (covered == 0) return 0;
        insurance[token] -= covered;
        emit Events.InsurancePaid(marketId, token, covered);
        IERC20(token).safeTransfer(address(engine), covered);
    }

    /// @inheritdoc IGuaranteeVault
    function onInsuranceReceived(address token, uint256 amount) external onlyEngine {
        insurance[token] += amount;
        emit Events.InsuranceFunded(token, address(engine), amount);
    }

    // =========================================================================
    // Claims
    // =========================================================================

    /// @inheritdoc IGuaranteeVault
    /// @dev Governance, or the auditor that watches the reserve proof.
    function raiseClaim(address issuer, address asset, uint128 amount) external returns (uint256 id) {
        if (!registry.hasRole(Roles.OWNER, msg.sender) && !registry.hasRole(Roles.AUDITOR, msg.sender)) {
            revert Errors.NotAuthorized();
        }
        if (amount == 0) revert Errors.ZeroAmount();
        if (_bonds[issuer].amount == 0) revert Errors.BondLocked();

        id = _claims.length;
        _claims.push(
            Claim({
                issuer: issuer,
                asset: asset,
                amount: amount,
                raisedAt: uint40(block.timestamp),
                status: ClaimStatus.Raised
            })
        );
        openClaims[issuer] += 1;
        emit Events.ClaimRaised(id, issuer, asset, amount);
    }

    /// @inheritdoc IGuaranteeVault
    /// @dev The issuer objects inside the window. Governance then has to decide again.
    function disputeClaim(uint256 id) external {
        Claim storage c = _claim(id);
        if (msg.sender != c.issuer) revert Errors.NotAuthorized();
        if (c.status != ClaimStatus.Raised) revert Errors.InvalidClaimStatus(id);
        if (block.timestamp >= uint256(c.raisedAt) + DISPUTE_WINDOW) revert Errors.DisputeWindowClosed(id);
        c.status = ClaimStatus.Disputed;
        emit Events.ClaimDisputed(id);
    }

    /// @inheritdoc IGuaranteeVault
    /// @dev Upheld: the claim runs again from its original date. Rejected: it is cancelled.
    function resolveDispute(uint256 id, bool uphold) external onlyRole(Roles.OWNER) {
        Claim storage c = _claim(id);
        if (c.status != ClaimStatus.Disputed) revert Errors.InvalidClaimStatus(id);
        if (uphold) {
            c.status = ClaimStatus.Raised;
        } else {
            c.status = ClaimStatus.Cancelled;
            openClaims[c.issuer] -= 1;
        }
        emit Events.ClaimResolved(id, uphold);
    }

    /// @inheritdoc IGuaranteeVault
    function cancelClaim(uint256 id) external onlyRole(Roles.OWNER) {
        Claim storage c = _claim(id);
        if (c.status != ClaimStatus.Raised && c.status != ClaimStatus.Disputed) revert Errors.InvalidClaimStatus(id);
        c.status = ClaimStatus.Cancelled;
        openClaims[c.issuer] -= 1;
        emit Events.ClaimResolved(id, false);
    }

    /// @inheritdoc IGuaranteeVault
    /// @dev What is cut goes to the insurance balance of the bond token. A bond smaller
    /// than the claim is cut entirely.
    function executeClaim(uint256 id) external nonReentrant {
        Claim storage c = _claim(id);
        if (c.status != ClaimStatus.Raised) revert Errors.InvalidClaimStatus(id);
        if (block.timestamp < uint256(c.raisedAt) + DISPUTE_WINDOW) revert Errors.DisputeWindowOpen(id);

        Bond storage b = _bonds[c.issuer];
        uint256 cut = MathLib.min(c.amount, b.amount);
        b.amount -= uint128(cut);
        insurance[address(bondToken)] += cut;
        c.status = ClaimStatus.Executed;
        openClaims[c.issuer] -= 1;

        emit Events.ClaimExecuted(id, c.issuer, cut);
        emit Events.InsuranceFunded(address(bondToken), c.issuer, cut);
    }

    // =========================================================================
    // Views
    // =========================================================================

    /// @inheritdoc IGuaranteeVault
    function bonds(address issuer) external view returns (Bond memory) {
        return _bonds[issuer];
    }

    /// @inheritdoc IGuaranteeVault
    function claims(uint256 id) external view returns (Claim memory) {
        return _claim(id);
    }

    /// @inheritdoc IGuaranteeVault
    function claimCount() external view returns (uint256) {
        return _claims.length;
    }

    /// @inheritdoc IGuaranteeVault
    function isBonded(address issuer) external view returns (bool) {
        Bond storage b = _bonds[issuer];
        return b.required != 0 && b.amount >= b.required && b.exitRequestedAt == 0;
    }

    /// @inheritdoc IGuaranteeVault
    function requiredFor(uint256 mintCapValue) external pure returns (uint256) {
        uint256 share = mintCapValue * BOND_BPS / 10_000;
        return share > MIN_BOND ? share : MIN_BOND;
    }

    function _claim(uint256 id) internal view returns (Claim storage) {
        if (id >= _claims.length) revert Errors.InvalidClaimStatus(id);
        return _claims[id];
    }
}
