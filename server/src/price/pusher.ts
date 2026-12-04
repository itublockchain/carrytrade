import { priceModuleAbi } from "@carrywall/abi";
import type { Hex } from "viem";

import type { ChainContext } from "../chain.ts";
import { Unavailable } from "../errors.ts";
import { logger, type Logger } from "../log.ts";
import { Loop } from "../loop.ts";
import type { PriceSource } from "./source.ts";

/**
 * Writes the current prices to PriceModule with a transaction of the server wallet.
 *
 * The protocol does not need this: every transaction that needs a price brings its own
 * payload. The pushes exist for the reads. healthFactor and previewOpen answer from the
 * stored price, and an FX observation is only good for ten minutes, so without a push
 * now and then the interface would be looking at stale numbers. The demo panel also
 * pushes right after it moves a rate, which is what makes the health factor on screen
 * fall while the slider moves.
 */
export class PricePusher {
  private readonly log: Logger;
  private readonly loop: Loop;

  private readonly ctx: ChainContext;
  private readonly source: PriceSource;

  constructor(ctx: ChainContext, source: PriceSource, quiet = false) {
    this.ctx = ctx;
    this.source = source;
    this.log = logger("price", quiet);
    this.loop = new Loop(
      () => this.push(),
      (error) => this.log.error("push failed", error),
    );
  }

  start(intervalMs: number): void {
    if (!this.ctx.wallet || intervalMs === 0) return;
    this.loop.start(intervalMs);
  }

  stop(): Promise<void> {
    return this.loop.stop();
  }

  /** Pushes every feed. Returns the transaction hash, or null if there was nothing to push. */
  async push(): Promise<Hex | null> {
    const wallet = this.ctx.wallet;
    if (!wallet) throw new Unavailable("No LIQUIDATOR_KEY: this server cannot send transactions.");
    const tokens = [...this.ctx.tokens.values()].map((t) => t.address);

    return this.ctx.serialize(async () => {
      const packet = await this.source.packet(tokens);
      if (packet.payload === "0x") return null;
      const hash = await wallet.writeContract({
        address: this.ctx.deployment.priceModule,
        abi: priceModuleAbi,
        functionName: "update",
        args: [packet.payload],
      });
      const receipt = await this.ctx.publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`price push ${hash} reverted`);
      return hash;
    });
  }
}
