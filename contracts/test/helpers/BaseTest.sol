// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CarryRouter} from "../../src/CarryRouter.sol";
import {MarketEngine} from "../../src/MarketEngine.sol";
import {PriceModule} from "../../src/PriceModule.sol";
import {RateModel} from "../../src/RateModel.sol";
import {Registry} from "../../src/Registry.sol";
import {SwapPool} from "../../src/SwapPool.sol";
import {CloseParams, OpenParams} from "../../src/interfaces/ICarryRouter.sol";
import {MarketConfig, MarketState, Position} from "../../src/interfaces/IMarketEngine.sol";
import {Feeds, FxSource, Update} from "../../src/interfaces/IPriceModule.sol";
import {Curve} from "../../src/interfaces/IRateModel.sol";
import {Asset, WrapModel} from "../../src/interfaces/IRegistry.sol";
import {IWUSDC} from "../../src/interfaces/IWUSDC.sol";
import {MathLib} from "../../src/libraries/MathLib.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {MockFundingToken} from "../../src/mocks/MockFundingToken.sol";
import {MockYieldToken} from "../../src/mocks/MockYieldToken.sol";
import {WUSDC} from "../../src/tokens/WUSDC.sol";

/// @notice Deploys the whole demo system the way script/Deploy.s.sol does and offers
/// helpers for signed prices, funding and positions.
abstract contract BaseTest is Test {
    using MathLib for uint256;

    uint256 internal constant WAD = 1e18;

    // ---- actors
    address internal admin = makeAddr("admin"); // OWNER and CURATOR
    address internal guardian = makeAddr("guardian");
    address internal feeRecipient = makeAddr("feeRecipient");
    address internal lender = makeAddr("lender");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal liquidator = makeAddr("liquidator");
    address internal stranger = makeAddr("stranger");
    uint256 internal signerKey = 0x5169;
    address internal signer;

    // ---- feeds
    bytes32 internal constant NAV_LIRA = keccak256("nav:mTRY");
    bytes32 internal constant FX_TRY = keccak256("fx:TRY/USD");
    bytes32 internal constant FX_JPY = keccak256("fx:JPY/USD");

    /// Fund value 1.20 lira and 48 lira per dollar: the token is worth exactly 0.025 dollar.
    uint128 internal constant NAV_LIRA_0 = 1.2e18;
    uint128 internal constant FX_TRY_0 = 20_833_333_333_333_334;
    uint128 internal constant FX_JPY_0 = 0.0064e18;
    uint256 internal constant PRICE_LIRA_0 = 0.025e18;

    // ---- system
    WUSDC internal wusdc;
    MockYieldToken internal lira;
    MockFundingToken internal yen;
    Registry internal registry;
    PriceModule internal priceModule;
    RateModel internal usdRate;
    RateModel internal jpyRate;
    MarketEngine internal engine;
    SwapPool internal pool;
    CarryRouter internal router;

    bytes32 internal liraUsdc; // lira rate token against WUSDC
    bytes32 internal liraYen; // lira rate token against yen
    bytes32 internal liraPool;
    bytes32 internal yenPool;

    // ---- current prices, kept so they can be signed again after time moves
    uint128 internal nav = NAV_LIRA_0;
    uint128 internal fxTry = FX_TRY_0;
    uint128 internal fxJpy = FX_JPY_0;
    FxSource internal fxSource = FxSource.Market;
    uint40 private _lastPriceTs;

    function setUp() public virtual {
        vm.warp(1_796_000_000);
        signer = vm.addr(signerKey);

        vm.startPrank(admin);
        wusdc = new WUSDC();
        lira = new MockYieldToken("Mock Lira Rate Token", "mTRY");
        yen = new MockFundingToken("Mock Yen", "mJPY");

        registry = new Registry(admin);
        registry.grantRole(Roles.CURATOR, admin);
        registry.grantRole(Roles.GUARDIAN, guardian);
        registry.register(address(wusdc), _asset("USD", true));
        registry.register(address(lira), _asset("TRY", false));
        registry.register(address(yen), _asset("JPY", true));
        registry.grantRole(Roles.MINTER, address(lira));
        registry.grantRole(Roles.MINTER, address(yen));
        lira.setRegistry(registry);
        yen.setRegistry(registry);

        priceModule = new PriceModule(admin);
        priceModule.grantRole(Roles.CURATOR, admin);
        priceModule.setFeeds(address(wusdc), _feeds(0, 0));
        priceModule.setFeeds(address(lira), _feeds(NAV_LIRA, FX_TRY));
        priceModule.setFeeds(address(yen), _feeds(0, FX_JPY));
        priceModule.setSigner(signer, true);

        usdRate = new RateModel(Curve({base: 0.02e18, slope1: 0.075e18, kink: 0.8e18, slope2: 1.6e18}));
        jpyRate = new RateModel(Curve({base: 0.005e18, slope1: 0.05e18, kink: 0.8e18, slope2: 1.6e18}));

        engine = new MarketEngine(priceModule, registry, feeRecipient);
        liraUsdc = engine.createMarket(_marketConfig(address(lira), address(wusdc), address(usdRate), 500_000e18));
        liraYen = engine.createMarket(_marketConfig(address(lira), address(yen), address(jpyRate), 80_000_000e18));

        pool = new SwapPool(priceModule, registry);
        liraPool = pool.createPool(address(lira), address(wusdc), _feeBps(), _offHoursFeeBps());
        yenPool = pool.createPool(address(yen), address(wusdc), _feeBps(), _offHoursFeeBps());

        router = new CarryRouter(engine, pool, priceModule, IWUSDC(address(wusdc)));
        vm.stopPrank();

        _pushPrices();
    }

    // ---- configuration hooks

    function _feeBps() internal pure virtual returns (uint16) {
        return 10;
    }

    function _offHoursFeeBps() internal pure virtual returns (uint16) {
        return 50;
    }

    /// Wide, the way the demo runs it: the FX rate is moved hard on stage.
    function _maxJump() internal pure virtual returns (uint64) {
        return 0.5e18;
    }

    function _asset(bytes3 currency, bool isFunding) internal view returns (Asset memory a) {
        a.issuer = admin;
        a.currency = currency;
        a.model = WrapModel.LockAndMint;
        a.isFunding = isFunding;
        a.mintCap = type(uint128).max;
        a.dailyInflowCap = type(uint128).max;
    }

    function _feeds(bytes32 navFeedId, bytes32 fxFeedId) internal pure returns (Feeds memory) {
        return Feeds({
            navFeedId: navFeedId,
            fxFeedId: fxFeedId,
            navMaxAge: 36 hours,
            fxMaxAgeMarket: 10 minutes,
            fxMaxAgeOffHours: 60 minutes,
            maxJump: _maxJump()
        });
    }

    /// Turkish lira parameters of the technical design.
    function _marketConfig(address collateral, address debt, address rateModel, uint128 borrowCap)
        internal
        pure
        returns (MarketConfig memory)
    {
        return MarketConfig({
            collateral: collateral,
            debt: debt,
            rateModel: rateModel,
            ltv: 0.65e18,
            lltv: 0.72e18,
            liqBonus: 0.08e18,
            closeFactor: 0.5e18,
            weekendHaircut: 0.1e18,
            protocolFeeBps: 1000,
            borrowCap: borrowCap,
            permissioned: false,
            paused: false
        });
    }

    // ---- prices

    /// @dev Stamps observations up to five minutes in the past and one second apart, so
    /// a test can move the price many times without moving block time. No time, no interest,
    /// and the numbers of the scenario table come out exact.
    function _nextPriceTs() private returns (uint40 ts) {
        ts = uint40(block.timestamp) - 300;
        if (ts <= _lastPriceTs) ts = _lastPriceTs + 1;
        if (ts > block.timestamp) vm.warp(ts);
        _lastPriceTs = ts;
    }

    function _sign(Update memory u) internal view returns (bytes memory) {
        return _signWith(signerKey, u);
    }

    function _signWith(uint256 key, Update memory u) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encode(block.chainid, address(priceModule), u)));
        return abi.encodePacked(r, s, v);
    }

    function _payload(Update memory u) internal view returns (bytes memory) {
        Update[] memory updates = new Update[](1);
        updates[0] = u;
        return _payload(updates);
    }

    function _payload(Update[] memory updates) internal view returns (bytes memory) {
        bytes[] memory signatures = new bytes[](updates.length);
        for (uint256 i; i < updates.length; ++i) {
            signatures[i] = _sign(updates[i]);
        }
        return abi.encode(updates, signatures);
    }

    /// Signed payload with the current values and a fresh timestamp.
    function _pricePayload() internal returns (bytes memory) {
        uint40 ts = _nextPriceTs();
        Update[] memory extra = _extraUpdates(ts);
        Update[] memory updates = new Update[](3 + extra.length);
        updates[0] = Update({feedId: NAV_LIRA, value: nav, timestamp: ts, source: FxSource.Market});
        updates[1] = Update({feedId: FX_TRY, value: fxTry, timestamp: ts, source: fxSource});
        updates[2] = Update({feedId: FX_JPY, value: fxJpy, timestamp: ts, source: fxSource});
        for (uint256 i; i < extra.length; ++i) {
            updates[3 + i] = extra[i];
        }
        return _payload(updates);
    }

    /// Feeds of tokens a test adds on top of the demo system.
    function _extraUpdates(uint40) internal view virtual returns (Update[] memory) {
        return new Update[](0);
    }

    function _pushPrices() internal {
        priceModule.update(_pricePayload());
    }

    /// Moves the dollar price of the lira rate token by moving the lira FX rate. The
    /// price has to be hit exactly, which works for the round numbers of the documents.
    function _setLiraPrice(uint256 usdPrice) internal {
        _setLiraPriceApprox(usdPrice);
        (uint256 price,) = priceModule.getPrice(address(lira));
        assertEq(price, usdPrice, "helper: lira price is not exact");
    }

    /// Same, for fuzzing: lands on the price or one wei next to it.
    function _setLiraPriceApprox(uint256 usdPrice) internal {
        fxTry = uint128(usdPrice.mulDivUp(WAD, nav));
        _pushPrices();
    }

    /// Walks the price to a far target in steps the jump limit accepts.
    function _walkLiraPrice(uint256 usdPrice) internal {
        uint256 current = _liraPrice();
        while (true) {
            uint256 next = usdPrice;
            if (usdPrice < current * 6 / 10) next = current * 6 / 10;
            if (usdPrice > current * 14 / 10) next = current * 14 / 10;
            _setLiraPriceApprox(next);
            if (next == usdPrice) return;
            current = next;
        }
    }

    function _setYenPrice(uint256 usdPrice) internal {
        fxJpy = uint128(usdPrice);
        _pushPrices();
    }

    function _setFxSource(FxSource source) internal {
        fxSource = source;
        _pushPrices();
    }

    function _liraPrice() internal view returns (uint256 price) {
        (price,) = priceModule.getPrice(address(lira));
    }

    // ---- funding

    function _mintWusdc(address to, uint256 amount) internal {
        vm.deal(address(this), address(this).balance + amount);
        wusdc.deposit{value: amount}();
        wusdc.transfer(to, amount);
    }

    function _mint(address token, address to, uint256 amount) internal {
        if (token == address(wusdc)) {
            _mintWusdc(to, amount);
        } else {
            vm.prank(admin);
            MockYieldToken(token).mint(to, amount);
        }
    }

    function _debtOf(bytes32 id) internal view returns (address) {
        return engine.config(id).debt;
    }

    function _supply(bytes32 id, address who, uint256 assets) internal returns (uint256 shares) {
        address debt = _debtOf(id);
        _mint(debt, who, assets);
        vm.startPrank(who);
        IERC20(debt).approve(address(engine), type(uint256).max);
        shares = engine.supply(id, assets, who);
        vm.stopPrank();
    }

    function _supplyCollateral(bytes32 id, address who, uint256 amount) internal {
        _mint(address(lira), who, amount);
        vm.startPrank(who);
        lira.approve(address(engine), type(uint256).max);
        engine.supplyCollateral(id, amount, who);
        vm.stopPrank();
    }

    function _borrow(bytes32 id, address who, uint256 assets) internal returns (uint256 shares) {
        vm.prank(who);
        shares = engine.borrow(id, assets, who, who);
    }

    /// 1,000,000 WUSDC and 200,000,000 yen ready to be borrowed.
    function _seedLending() internal {
        _supply(liraUsdc, lender, 1_000_000e18);
        _supply(liraYen, lender, 200_000_000e18);
    }

    /// Both pools deep enough for every test position.
    function _seedPools() internal {
        _mint(address(lira), admin, 100_000_000e18);
        _mint(address(yen), admin, 500_000_000e18);
        _mintWusdc(admin, 4_000_000e18);
        vm.startPrank(admin);
        lira.approve(address(pool), type(uint256).max);
        yen.approve(address(pool), type(uint256).max);
        wusdc.approve(address(pool), type(uint256).max);
        pool.addLiquidity(liraPool, 100_000_000e18, 2_000_000e18);
        pool.addLiquidity(yenPool, 500_000_000e18, 2_000_000e18);
        vm.stopPrank();
    }

    // ---- router

    function _openParams(bytes32 id, uint256 borrowAmount) internal returns (OpenParams memory) {
        return OpenParams({
            marketId: id,
            borrowAmount: borrowAmount,
            minCollateralOut: 0,
            deadline: uint40(block.timestamp),
            priceUpdate: _pricePayload()
        });
    }

    function _open(bytes32 id, address who, uint256 equity, uint256 borrowAmount)
        internal
        returns (uint256 collateralOut)
    {
        OpenParams memory p = _openParams(id, borrowAmount);
        vm.deal(who, who.balance + equity);
        vm.startPrank(who);
        if (!engine.isOperator(who, address(router))) engine.setOperator(address(router), true);
        collateralOut = router.open{value: equity}(p);
        vm.stopPrank();
    }

    function _closeAll(bytes32 id, address who) internal returns (uint256 usdcOut) {
        CloseParams memory p = CloseParams({
            marketId: id,
            repayShares: type(uint256).max,
            collateralIn: type(uint256).max,
            minUsdcOut: 0,
            deadline: uint40(block.timestamp),
            priceUpdate: _pricePayload()
        });
        vm.prank(who);
        usdcOut = router.close(p);
    }

    // ---- assertions

    function _assertRouterEmpty() internal view {
        assertEq(address(router).balance, 0, "router holds native USDC");
        assertEq(wusdc.balanceOf(address(router)), 0, "router holds WUSDC");
        assertEq(lira.balanceOf(address(router)), 0, "router holds the rate token");
        assertEq(yen.balanceOf(address(router)), 0, "router holds yen");
    }
}
