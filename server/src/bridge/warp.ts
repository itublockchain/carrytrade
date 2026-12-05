// What it takes to carry an Avalanche Warp message from one chain to another.
//
// A contract hands a message to the Warp precompile, which emits it in a log. Validators
// of the sending chain sign the message, and anyone can collect their signatures into
// one aggregate. The receiving chain checks that aggregate itself: the signed message
// travels in the transaction's access list, under the precompile's address, and the
// chain verifies it before the transaction runs. The carrier needs no permission and
// cannot change a byte.
//
// Checked on the project's L1 with a real C-Chain message: the L1 accepted it.
import { keccak256, toBytes, type AccessList, type Address, type Hex, type Log } from "viem";

export const WARP_PRECOMPILE: Address = "0x0200000000000000000000000000000000000005";
export const TELEPORTER_MESSENGER: Address = "0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf";
export const DEFAULT_AGGREGATOR = "https://glacier-api.avax.network/v1/signatureAggregator/fuji/aggregateSignatures";

const SEND_WARP_MESSAGE = keccak256(toBytes("SendWarpMessage(address,bytes32,bytes)"));

/** The unsigned Warp messages a transaction sent, read from its receipt. */
export function unsignedMessages(logs: ReadonlyArray<Pick<Log, "address" | "topics" | "data">>): Hex[] {
  const messages: Hex[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== WARP_PRECOMPILE || log.topics[0] !== SEND_WARP_MESSAGE) continue;
    // the data is one ABI encoded `bytes`: offset, length, content
    const data = log.data.slice(2);
    const offset = Number(BigInt(`0x${data.slice(0, 64)}`)) * 2;
    const length = Number(BigInt(`0x${data.slice(offset, offset + 64)}`)) * 2;
    messages.push(`0x${data.slice(offset + 64, offset + 64 + length)}`);
  }
  return messages;
}

/**
 * The access list that carries a signed message: its bytes, an 0xff end marker, zeros up
 * to a multiple of 32, cut into 32 byte storage keys under the precompile's address.
 */
export function warpAccessList(signedMessage: string): AccessList {
  const hex = signedMessage.startsWith("0x") ? signedMessage.slice(2) : signedMessage;
  let padded = `${hex}ff`;
  if (padded.length % 64 !== 0) padded += "0".repeat(64 - (padded.length % 64));
  const storageKeys: Hex[] = [];
  for (let i = 0; i < padded.length; i += 64) storageKeys.push(`0x${padded.slice(i, i + 64)}`);
  return [{ address: WARP_PRECOMPILE, storageKeys }];
}

/** Asks the aggregation service for the validators' signature on a message. */
export async function aggregateSignatures(url: string, message: Hex, attempts = 5): Promise<Hex> {
  let problem = "no answer";
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = (await response.json()) as { signedMessage?: string; message?: unknown };
      if (response.ok && body.signedMessage) {
        return (body.signedMessage.startsWith("0x") ? body.signedMessage : `0x${body.signedMessage}`) as Hex;
      }
      problem = `HTTP ${response.status} ${JSON.stringify(body.message ?? "")}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    // a block that was just accepted may not be signable for a moment
    await new Promise((resolve) => setTimeout(resolve, 3_000 * (attempt + 1)));
  }
  throw new Error(`The signature aggregator did not sign the message: ${problem}`);
}
