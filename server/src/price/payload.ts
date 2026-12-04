import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";

/** One signed value, the Update struct of PriceModule. source: 0 market, 1 off-hours. */
export interface Update {
  feedId: Hex;
  value: bigint;
  timestamp: number;
  source: 0 | 1;
}

const UPDATE = {
  type: "tuple",
  components: [
    { name: "feedId", type: "bytes32" },
    { name: "value", type: "uint128" },
    { name: "timestamp", type: "uint40" },
    { name: "source", type: "uint8" },
  ],
} as const;

/**
 * What a signer signs: keccak256(abi.encode(block.chainid, address(priceModule), update)).
 * Chain id and contract address are inside, so the signature is useless anywhere else.
 */
export function updateDigest(chainId: number, priceModule: Address, update: Update): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "uint256" }, { type: "address" }, UPDATE], [BigInt(chainId), priceModule, update]),
  );
}

/** The bytes PriceModule.update, CarryRouter and MarketEngine.liquidate take. */
export function encodePayload(updates: Update[], signatures: Hex[]): Hex {
  if (updates.length !== signatures.length) throw new Error("one signature per update");
  return encodeAbiParameters([{ type: "tuple[]", components: UPDATE.components }, { type: "bytes[]" }], [updates, signatures]);
}

export interface Signer {
  address: Address;
  sign(parameters: { hash: Hex }): Promise<Hex>;
}

/** Signs the raw digest, without a message prefix. That is what PriceModule recovers from. */
export async function signPayload(signer: Signer, chainId: number, priceModule: Address, updates: Update[]): Promise<Hex> {
  const signatures = await Promise.all(updates.map((u) => signer.sign({ hash: updateDigest(chainId, priceModule, u) })));
  return encodePayload(updates, signatures);
}
