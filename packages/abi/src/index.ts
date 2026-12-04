import { deployments } from "./generated/deployments.ts";
import type { Deployment } from "./types.ts";

export * from "./generated/abis.ts";
export { deployments } from "./generated/deployments.ts";
export * from "./chain.ts";
export type * from "./types.ts";

/** Addresses of a chain. Throws for a chain nothing was deployed to. */
export function getDeployment(chainId: number): Deployment {
  const deployment = deployments[chainId];
  if (!deployment) {
    throw new Error(`No Carrywall deployment for chain ${chainId}. Known chains: ${Object.keys(deployments).join(", ") || "none"}`);
  }
  return deployment;
}
