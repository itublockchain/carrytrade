import { createPublicClient, http } from "viem";
import { createConfig } from "wagmi";
import { injected, walletConnect } from "wagmi/connectors";

import { chain, RPC_URL } from "./config";

/** WalletConnect needs a project id from Reown Cloud. Without one the phone option is hidden. */
export const WC_PROJECT_ID = (import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined) ?? "";

export const wagmiConfig = createConfig({
  chains: [chain],
  connectors: [
    injected({ shimDisconnect: true }),
    ...(WC_PROJECT_ID
      ? [
          walletConnect({
            projectId: WC_PROJECT_ID,
            // the QR code is drawn by our own connect window
            showQrModal: false,
            metadata: {
              name: "carrytrade",
              description: "Carry trade exchange on its own Avalanche L1",
              url: typeof window !== "undefined" ? window.location.origin : "https://carrytrade.fi",
              icons: [],
            },
          }),
        ]
      : []),
  ],
  transports: { [chain.id]: http(RPC_URL, { batch: { wait: 16 } }) },
  multiInjectedProviderDiscovery: true,
});

/** Reads that do not need a wallet. Batched, because the node behind /rpc dislikes bursts. */
export const publicClient = createPublicClient({
  chain,
  transport: http(RPC_URL, { batch: { wait: 16 }, retryCount: 4 }),
  batch: { multicall: { wait: 16 } },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
