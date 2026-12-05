import { timingSafeEqual } from "node:crypto";

import { registryAbi } from "@carrywall/abi";
import { WAD, parseWad } from "@carrywall/math";
import express, { type NextFunction, type Request, type Response } from "express";
import { isAddress, type Address, type Hex } from "viem";

import type { BridgedAsset } from "../bridge/config.ts";
import type { BridgeRelayer } from "../bridge/relayer.ts";
import type { ChainContext, TokenInfo } from "../chain.ts";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import { BadRequest, Forbidden, NotFound } from "../errors.ts";
import type { Indexer } from "../indexer/indexer.ts";
import type { Liquidator } from "../liquidator/liquidator.ts";
import { logger } from "../log.ts";
import type { DemoPriceSource } from "../price/demo.ts";
import type { PricePusher } from "../price/pusher.ts";
import { hasPrice, priceOf, type PriceSource } from "../price/source.ts";
import { marketView, positionView, yieldOf, type MarketView } from "../views.ts";
import { explorerRouter } from "./explorer.ts";
import { rpcRouter } from "./rpc.ts";

export interface AppDeps {
  ctx: ChainContext;
  config: Config;
  store: Store;
  source: PriceSource;
  /** The same object as `source` in demo mode, null in live mode. */
  demo: DemoPriceSource | null;
  indexer: Indexer;
  liquidator: Liquidator;
  pusher: PricePusher;
  /** Rate tokens that are locked on another chain and minted here. */
  bridged: BridgedAsset[];
  relayer: BridgeRelayer;
}

const log = logger("api");

function address(value: unknown, what = "address"): Address {
  if (typeof value !== "string" || !isAddress(value)) throw new BadRequest(`"${String(value)}" is not an ${what}`);
  return value;
}

function integer(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new BadRequest(`"${String(value)}" is not a non-negative integer`);
  return Math.min(n, max);
}

function decimal(value: unknown, what: string): bigint {
  if (typeof value !== "string" && typeof value !== "number") throw new BadRequest(`${what} has to be a decimal number`);
  try {
    return parseWad(String(value));
  } catch {
    throw new BadRequest(`${what} has to be a decimal number, got "${String(value)}"`);
  }
}

function tokenJson(t: TokenInfo) {
  return { address: t.address, symbol: t.symbol, name: t.name, currency: t.currency, isFunding: t.isFunding };
}

export function createApp(deps: AppDeps): express.Express {
  const { ctx, config, store, source, demo, indexer, liquidator, pusher, bridged, relayer } = deps;
  const app = express();
  app.disable("x-powered-by");
  // Amounts are bigint all the way and leave as decimal strings.
  app.set("json replacer", (_key: string, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", config.corsOrigin);
    res.setHeader("Access-Control-Allow-Headers", "content-type, x-admin-token, authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // The chain's RPC for wallets and interfaces. It reads its own, larger bodies, so it
  // is mounted ahead of the parser the API uses.
  app.use("/rpc", rpcRouter(config));

  app.use(express.json({ limit: "32kb" }));

  const now = async () => Number(await ctx.chainTime());

  async function views(): Promise<Map<string, MarketView>> {
    const at = await now();
    const map = new Map<string, MarketView>();
    for (const row of store.markets()) {
      // a market whose token was listed after this server started, or has no price yet, is not shown
      const collateral = ctx.tokens.get(row.collateral.toLowerCase());
      const debt = ctx.tokens.get(row.debt.toLowerCase());
      if (!collateral || !debt || !hasPrice(source, collateral) || !hasPrice(source, debt)) continue;
      map.set(row.id, await marketView(ctx, store, source, row, at));
    }
    return map;
  }

  /** Tokens that have a price. A token listed moments ago may not have one yet. */
  const priced = () => [...ctx.tokens.values()].filter((t) => hasPrice(source, t));

  function marketJson(m: MarketView) {
    return {
      ...m,
      collateral: tokenJson(ctx.token(m.collateral)),
      debt: tokenJson(ctx.token(m.debt)),
    };
  }

  // ---- monitoring

  app.get("/health", (_req, res) => {
    const feeds = [...ctx.tokens.values()].flatMap((t) => [t.navFeedId, t.fxFeedId]);
    const lastPrice = feeds.reduce((max, id) => Math.max(max, store.latestPrice(id)?.timestamp ?? 0), 0);
    res.json({
      ok: true,
      mode: config.mode,
      chainId: config.chainId,
      head: indexer.head,
      lastIndexedBlock: indexer.nextBlock() - 1n,
      lastPriceTimestamp: lastPrice,
      events: store.eventCount(),
      priceSigner: demo?.signerAddress ?? null,
      liquidator: liquidator.address,
    });
  });

  // ---- prices

  /** Signed update packet for the requested tokens, all of them by default. */
  app.get("/price", async (req, res) => {
    const requested = typeof req.query.tokens === "string" && req.query.tokens !== "" ? req.query.tokens.split(",") : null;
    const tokens = requested ? requested.map((t) => ctx.token(address(t, "token address"))) : priced();
    const packet = await source.packet(tokens.map((t) => t.address));
    res.json({
      ...packet,
      prices: Object.fromEntries(tokens.map((t) => [t.address, priceOf(source, t)])),
    });
  });

  /** Observations of one feed as they landed on chain, oldest first. */
  app.get("/prices/history", (req, res) => {
    const feed = String(req.query.feed ?? "");
    if (!/^0x[0-9a-fA-F]{64}$/.test(feed)) throw new BadRequest("feed has to be a 32 byte feed id");
    res.json(store.priceHistory(feed.toLowerCase(), integer(req.query.since, 0, Number.MAX_SAFE_INTEGER), integer(req.query.limit, 500, 5_000)));
  });

  // ---- tokens and markets

  // Registry cards change when somebody mints or the curator moves a cap. A few seconds
  // of reuse keeps a busy interface from turning into a stream of requests to the chain.
  let assetsCache: { at: number; value: Promise<ReadonlyArray<Awaited<ReturnType<typeof readAsset>>>> } | null = null;
  function readAsset(token: Address) {
    return ctx.publicClient.readContract({
      address: ctx.deployment.registry,
      abi: registryAbi,
      functionName: "assets",
      args: [token],
    });
  }
  function assets() {
    if (!assetsCache || Date.now() - assetsCache.at > Math.max(config.chainTimeTtlMs, 0) * 3) {
      assetsCache = { at: Date.now(), value: Promise.all([...ctx.tokens.values()].map((t) => readAsset(t.address))) };
      assetsCache.value.catch(() => (assetsCache = null));
    }
    return assetsCache.value;
  }

  /** Identity card of every token with its price, its yield and its remaining mint limit. */
  app.get("/tokens", async (_req, res) => {
    const at = await now();
    const cards_ = await assets();
    const cards = await Promise.all(
      [...ctx.tokens.values()].map(async (t, i) => {
        const asset = cards_[i]!;
        if (!hasPrice(source, t)) return null;
        return {
          ...tokenJson(t),
          issuer: asset.issuer,
          permissioned: asset.permissioned,
          paused: asset.paused,
          mintCap: asset.mintCap,
          minted: asset.minted,
          dailyInflowCap: asset.dailyInflowCap,
          ...priceOf(source, t),
          annualYield: t.isFunding ? null : yieldOf(ctx, store, source, t.address, at),
        };
      }),
    );
    res.json(cards.filter((card) => card !== null));
  });

  app.get("/markets", async (_req, res) => {
    res.json([...(await views()).values()].map(marketJson));
  });

  /** Borrow rate of a market at every accrual, newest first. The rate chart reads this. */
  app.get("/markets/:id/rates", (req, res) => {
    const id = String(req.params.id).toLowerCase();
    if (!store.market(id)) throw new NotFound(`No market ${id}`);
    res.json(
      store.eventsOfMarket(id, "Accrue", integer(req.query.limit, 200, 2_000)).map((e) => ({
        block: e.block,
        timestamp: e.timestamp,
        rate: e.args.rate,
        interest: e.args.interest,
      })),
    );
  });

  // ---- positions

  app.get("/positions/:address", async (req, res) => {
    const account = address(req.params.address).toLowerCase();
    const markets = await views();
    const positions = store
      .positionsOf(account)
      .filter((p) => p.supplyShares !== 0n || p.borrowShares !== 0n || p.collateral !== 0n)
      .map((p) => {
        const market = markets.get(p.marketId)!;
        return { ...positionView(market, p), market: marketJson(market) };
      });
    res.json(positions);
  });

  app.get("/history/:address", (req, res) => {
    const account = address(req.params.address).toLowerCase();
    const before = req.query.before === undefined ? undefined : integer(req.query.before, 0, Number.MAX_SAFE_INTEGER);
    res.json(store.eventsOf(account, integer(req.query.limit, 100, 1_000), before));
  });

  /**
   * Carry league. For every address that used the router: what it put in, what it took
   * out, and what its open positions are worth now. Ranked by profit in dollars.
   * `since` is a unix timestamp and should be the start of the league week.
   */
  app.get("/leaderboard", async (req, res) => {
    const since = integer(req.query.since, 0, Number.MAX_SAFE_INTEGER);
    const markets = await views();
    const players = new Map<string, { deposited: bigint; withdrawn: bigint; opens: number; closes: number }>();
    const player = (account: string) => {
      let p = players.get(account);
      if (!p) players.set(account, (p = { deposited: 0n, withdrawn: 0n, opens: 0, closes: 0 }));
      return p;
    };
    for (const e of store.eventsNamed("PositionOpened", since)) {
      const p = player(e.account!);
      p.deposited += BigInt(String(e.args.equity));
      p.opens += 1;
    }
    for (const e of store.eventsNamed("PositionClosed", since)) {
      const p = player(e.account!);
      p.withdrawn += BigInt(String(e.args.usdcOut));
      p.closes += 1;
    }

    const rows = [...players.entries()].map(([account, p]) => {
      const open = store
        .positionsOf(account)
        .filter((x) => x.collateral !== 0n)
        .map((x) => {
          const market = markets.get(x.marketId)!;
          const view = positionView(market, x);
          return {
            marketId: x.marketId,
            // which rate is earned and which currency is borrowed
            earns: ctx.token(market.collateral).currency,
            borrows: view.debt === 0n ? null : ctx.token(market.debt).currency,
            collateralValue: view.collateralValue,
            debtValue: view.debtValue,
            healthFactor: view.healthFactor,
          };
        });
      const openEquity = open.reduce((sum, x) => sum + x.collateralValue - x.debtValue, 0n);
      const profit = p.withdrawn + openEquity - p.deposited;
      return {
        account,
        ...p,
        openEquity,
        profit,
        return: p.deposited === 0n ? 0n : (profit * WAD) / p.deposited,
        positions: open,
      };
    });
    rows.sort((a, b) => (a.profit === b.profit ? 0 : a.profit > b.profit ? -1 : 1));
    res.json(rows.map((row, i) => ({ rank: i + 1, ...row })));
  });

  // ---- demo panel

  /** Admin endpoints need the secret and only exist in demo mode. */
  function admin(req: Request, _res: Response, next: NextFunction): void {
    if (config.mode !== "demo" || !demo) throw new Forbidden("Admin endpoints are only open in demo mode.");
    if (!config.adminToken) throw new Forbidden("ADMIN_TOKEN is not set, admin endpoints are closed.");
    const header = req.header("x-admin-token") ?? req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    const given = Buffer.from(header);
    const expected = Buffer.from(config.adminToken);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Forbidden("Wrong admin token.");
    next();
  }

  /** Pushes after a change of the demo panel. Not being able to push is not an error of the request. */
  async function pushed(): Promise<Hex | null> {
    if (!ctx.wallet) return null;
    try {
      return await pusher.push();
    } catch (error) {
      log.warn("push after an admin change failed", error);
      return null;
    }
  }

  /**
   * Sets the FX rate of a currency: { currency, usdPerUnit } or { currency, unitsPerUsd },
   * for example { "currency": "TRY", "unitsPerUsd": "55" }. `source` switches between the
   * market and the off-hours feed, which is what turns weekend mode on.
   */
  app.post("/admin/fx", admin, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.currency !== "string") throw new BadRequest("currency is missing");
    let usdPerUnit: bigint | null = null;
    if (body.usdPerUnit !== undefined) usdPerUnit = decimal(body.usdPerUnit, "usdPerUnit");
    if (body.unitsPerUsd !== undefined) {
      const units = decimal(body.unitsPerUsd, "unitsPerUsd");
      if (units <= 0n) throw new BadRequest("unitsPerUsd has to be positive");
      usdPerUnit = (WAD * WAD + units - 1n) / units;
    }
    let feedSource: 0 | 1 | null = null;
    if (body.source !== undefined) {
      if (body.source !== "market" && body.source !== "offHours") throw new BadRequest('source is "market" or "offHours"');
      feedSource = body.source === "offHours" ? 1 : 0;
    }
    if (usdPerUnit === null && feedSource === null) throw new BadRequest("Nothing to change: give usdPerUnit, unitsPerUsd or source");

    demo!.setFx(body.currency, usdPerUnit, feedSource);
    const txHash = await pushed();
    res.json({ ok: true, txHash, prices: Object.fromEntries(priced().map((t) => [t.address, priceOf(source, t)])) });
  });

  /** Sets the fund value or the annual yield of a rate token: { token, value?, annualYield? }. */
  app.post("/admin/nav", admin, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.token !== "string") throw new BadRequest("token is missing: a symbol or an address");
    const value = body.value === undefined ? null : decimal(body.value, "value");
    const annualYield = body.annualYield === undefined ? null : decimal(body.annualYield, "annualYield");
    if (value === null && annualYield === null) throw new BadRequest("Nothing to change: give value or annualYield");

    demo!.setNav(body.token, value, annualYield);
    const txHash = await pushed();
    res.json({ ok: true, txHash, prices: Object.fromEntries(priced().map((t) => [t.address, priceOf(source, t)])) });
  });

  /** Runs the liquidator now instead of waiting for its next pass. */
  app.post("/admin/liquidate", admin, async (_req, res) => {
    res.json({ ok: true, liquidations: await liquidator.run() });
  });

  /** Carries the lock that a transaction on the hub chain passed on, without waiting for the loop. */
  app.post("/admin/relay", admin, async (req, res) => {
    const hubTx = (req.body as { hubTx?: unknown }).hubTx;
    if (typeof hubTx !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hubTx)) throw new BadRequest("hubTx has to be a transaction hash");
    res.json({ ok: true, deliveries: await relayer.deliverTransaction(hubTx as Hex) });
  });

  /** Writes the current prices to the chain now. */
  app.post("/admin/push", admin, async (_req, res) => {
    res.json({ ok: true, txHash: await pusher.push() });
  });

  // ---- bridged tokens

  /** Where each bridged token is locked, passed on and minted, and the locks carried to this chain. */
  app.get("/bridge", (_req, res) => {
    res.json({
      assets: bridged.map((b) => ({
        symbol: b.symbol,
        name: b.name,
        currency: b.currency,
        token: b.token,
        l1Portal: b.l1Portal,
        hub: { chainId: b.hubChainId, address: b.hub },
        source: { chainId: b.sourceChainId, portal: b.sourcePortal, wrapper: b.wrapper, asset: b.sourceAsset },
        markets: { usdc: b.marketUsdc, yen: b.marketYen },
        pool: b.pool,
      })),
      deliveries: relayer.deliveries().slice(0, 50),
    });
  });

  // ---- explorer

  app.use(
    "/explorer",
    explorerRouter({
      ctx,
      config,
      store,
      accounts: [
        { address: demo?.signerAddress ?? null, label: "Price signer (server)" },
        { address: liquidator.address, label: "Liquidator, price pusher and relayer (server)" },
        ...bridged.flatMap((b) => [
          { address: b.token, label: `${b.symbol}, bridged from chain ${b.sourceChainId}` },
          { address: b.l1Portal, label: `L1Portal of ${b.symbol}` },
        ]),
      ],
    }),
  );

  // ---- errors

  app.use((_req, _res, next) => next(new NotFound("No such endpoint")));
  app.use((error: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = typeof error.status === "number" ? error.status : 500;
    if (status >= 500) log.error("request failed", error);
    res.status(status).json({ error: status >= 500 && status !== 503 ? "Internal error" : error.message });
  });

  return app;
}
