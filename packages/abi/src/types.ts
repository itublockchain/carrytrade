export type Address = `0x${string}`;
export type Hex = `0x${string}`;

/** One deployment of the demo system, as written by contracts/script/Deploy.s.sol. */
export interface Deployment {
  chainId: number;
  /** Block the indexer starts from. */
  startBlock: number;
  deployer: Address;

  wusdc: Address;
  liraToken: Address;
  yenToken: Address;

  registry: Address;
  priceModule: Address;
  rateModelUsd: Address;
  rateModelJpy: Address;
  marketEngine: Address;
  swapPool: Address;
  carryRouter: Address;
  multicall3: Address;

  /** Lira rate token as collateral, WUSDC as debt. */
  marketLiraUsdc: Hex;
  /** Lira rate token as collateral, yen as debt. */
  marketLiraYen: Hex;
  poolLira: Hex;
  poolYen: Hex;

  feedNavLira: Hex;
  feedFxTry: Hex;
  feedFxJpy: Hex;
}
