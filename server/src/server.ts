import type { Server } from "node:http";

import { privateKeyToAccount } from "viem/accounts";

import { createApp } from "./api/app.ts";
import { connect, type ChainContext } from "./chain.ts";
import type { Config } from "./config.ts";
import { Store } from "./db.ts";
import { Indexer } from "./indexer/indexer.ts";
import { Liquidator } from "./liquidator/liquidator.ts";
import { logger } from "./log.ts";
import { DemoPriceSource } from "./price/demo.ts";
import { LivePriceSource } from "./price/live.ts";
import { PricePusher } from "./price/pusher.ts";
import type { PriceSource } from "./price/source.ts";

export interface Running {
  ctx: ChainContext;
  store: Store;
  source: PriceSource;
  demo: DemoPriceSource | null;
  indexer: Indexer;
  liquidator: Liquidator;
  pusher: PricePusher;
  /** Address the API listens on, for example http://127.0.0.1:8787. */
  url: string;
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Do not start the indexer, liquidator and push loops. Tests drive them by hand. */
  manual?: boolean;
  quiet?: boolean;
}

/** Wires the four modules together and starts them. */
export async function start(config: Config, options: StartOptions = {}): Promise<Running> {
  const log = logger("server", options.quiet);
  const ctx = await connect(config);
  const store = new Store(config.dbPath);

  let demo: DemoPriceSource | null = null;
  let source: PriceSource;
  if (config.mode === "demo") {
    demo = new DemoPriceSource(ctx, config, store, privateKeyToAccount(config.priceSignerKey!));
    await demo.init();
    source = demo;
  } else {
    source = new LivePriceSource(ctx, config, store);
  }

  const indexer = new Indexer(ctx, store, options.quiet);
  const pusher = new PricePusher(ctx, source, options.quiet);
  const liquidator = new Liquidator(ctx, config, store, source, indexer, options.quiet);
  const app = createApp({ ctx, config, store, source, demo, indexer, liquidator, pusher });

  await indexer.sync();
  if (!options.manual) {
    indexer.start(config.indexerIntervalMs);
    pusher.start(config.pricePushIntervalMs);
    liquidator.start(config.liquidatorIntervalMs);
  }

  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(config.port, () => resolve(s));
    s.once("error", reject);
  });
  const listening = server.address();
  const port = typeof listening === "object" && listening ? listening.port : config.port;

  log.info(`listening on ${port}`, {
    mode: config.mode,
    chainId: config.chainId,
    tokens: [...ctx.tokens.values()].map((t) => t.symbol),
    priceSigner: demo?.signerAddress ?? null,
    liquidator: liquidator.address,
    admin: config.mode === "demo" && config.adminToken ? "open" : "closed",
  });

  return {
    ctx,
    store,
    source,
    demo,
    indexer,
    liquidator,
    pusher,
    url: `http://127.0.0.1:${port}`,
    async stop() {
      await Promise.all([indexer.stop(), pusher.stop(), liquidator.stop()]);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}
