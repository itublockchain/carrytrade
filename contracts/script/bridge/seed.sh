#!/usr/bin/env bash
# Puts the first liquidity behind a cross-chain rate token that deploy.sh has set up.
#
#   ./script/bridge/seed.sh lock   on the source chain: takes the asset from Aave's faucet,
#                                  wraps it and locks it for the deployer on the L1
#   ./script/bridge/seed.sh l1     on the L1, once the tokens have arrived: lends WUSDC and
#                                  yen to the two markets and fills the swap pool
#
# Between the two the lock travels: CCIP waits for the source chain to finalise, which
# takes around twenty minutes from Ethereum Sepolia, and the server carries it from
# C-Chain to the L1.
set -euo pipefail

: "${DEPLOYER_KEY:?DEPLOYER_KEY is missing}"
step="${1:?say lock or l1}"
here="$(cd "$(dirname "$0")" && pwd)"
contracts="$here/../.."
SYMBOL="${TOKEN_SYMBOL:-waEURS}"
L1_CHAIN_ID="${L1_CHAIN_ID:-818718}"
state="$contracts/../packages/abi/addresses/bridge-$SYMBOL.json"
addresses="$contracts/../packages/abi/addresses/$L1_CHAIN_ID.json"
[ -f "$state" ] || { echo "no bridge deployment: $state" >&2; exit 1; }

get() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))' "$state" "$1"; }
field() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$addresses" "$1"; }
calc() { python3 -I -c 'import sys; print(eval(sys.argv[1], {"__builtins__": {}}, {}))' "$1"; }
first() { cut -d' ' -f1; }
deployer=$(cast wallet address --private-key "$DEPLOYER_KEY")

tx() {
  local label="$1" rpc="$2"; shift 2
  local out status hash
  out=$(cast send --rpc-url "$rpc" --private-key "$DEPLOYER_KEY" --json "$@")
  status=$(echo "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("status"))')
  hash=$(echo "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("transactionHash"))')
  echo "  $label: $hash"
  [ "$status" = "0x1" ] || { echo "transaction failed, stopping" >&2; exit 1; }
  sleep "${STEP_PAUSE:-2}"
}

case "$step" in
lock)
  : "${SOURCE_RPC_URL:?SOURCE_RPC_URL is missing}"
  # Aave's faucet on Ethereum Sepolia. It hands out 10,000 whole tokens a call.
  FAUCET="${SOURCE_FAUCET:-0xC959483DBa39aa9E78757139af0e9a2EDEb3f42D}"
  MINTS="${SEED_MINTS:-5}"
  asset=$(get sourceAsset); portal=$(get sourcePortal)
  decimals=$(cast call "$asset" 'decimals()(uint8)' --rpc-url "$SOURCE_RPC_URL")
  per_mint=$(calc "10000 * 10**$decimals")
  total=$(calc "$per_mint * $MINTS")
  echo "== source chain: $MINTS x 10,000 from the faucet, wrapped and locked for $deployer"
  for i in $(seq 1 "$MINTS"); do
    tx "faucet $i" "$SOURCE_RPC_URL" "$FAUCET" 'mint(address,address,uint256)' "$asset" "$deployer" "$per_mint"
  done
  tx "approve" "$SOURCE_RPC_URL" "$asset" 'approve(address,uint256)' "$portal" "$total"
  fee=$(cast call "$portal" 'quote()(uint256)' --rpc-url "$SOURCE_RPC_URL" | first)
  # a fifth on top in case the fee moves, the portal sends back what it does not use
  tx "wrap and lock" "$SOURCE_RPC_URL" "$portal" 'wrapAndLock(uint256,address)' "$total" "$deployer" --value "$(calc "$fee * 12 // 10")"
  echo "locked: $(cast call "$portal" 'locked()(uint256)' --rpc-url "$SOURCE_RPC_URL" | first) shares (18 decimals)"
  ;;
l1)
  : "${L1_RPC_URL:?L1_RPC_URL is missing}"
  token=$(get token)
  have=$(cast call "$token" 'balanceOf(address)(uint256)' "$deployer" --rpc-url "$L1_RPC_URL" | first)
  [ "$have" != "0" ] || { echo "the bridged tokens have not arrived on the L1 yet" >&2; exit 1; }
  # whole tokens
  LEND_USDC="${SEED_LEND_USDC:-100000}"
  LEND_YEN="${SEED_LEND_YEN:-15000000}"
  POOL_USDC="${SEED_POOL_USDC:-40000}"
  pool_tokens="${SEED_POOL_TOKENS:-$(calc "$have * 3 // 5")}"
  wusdc=$(field wusdc); yen=$(field yenToken); engine=$(field marketEngine); swap=$(field swapPool)
  wad() { calc "$1 * 10**18"; }
  echo "== L1: lending and pool liquidity for $SYMBOL ($(calc "$have // 10**18") arrived)"
  tx "wrap native USDC" "$L1_RPC_URL" "$wusdc" 'deposit()' --value "$(calc "$(wad "$LEND_USDC") + $(wad "$POOL_USDC")")"
  tx "approve WUSDC for lending" "$L1_RPC_URL" "$wusdc" 'approve(address,uint256)' "$engine" "$(wad "$LEND_USDC")"
  tx "lend WUSDC" "$L1_RPC_URL" "$engine" 'supply(bytes32,uint256,address)' "$(get marketUsdc)" "$(wad "$LEND_USDC")" "$deployer"
  tx "mint yen" "$L1_RPC_URL" "$yen" 'mint(address,uint256)' "$deployer" "$(wad "$LEND_YEN")"
  tx "approve yen for lending" "$L1_RPC_URL" "$yen" 'approve(address,uint256)' "$engine" "$(wad "$LEND_YEN")"
  tx "lend yen" "$L1_RPC_URL" "$engine" 'supply(bytes32,uint256,address)' "$(get marketYen)" "$(wad "$LEND_YEN")" "$deployer"
  tx "approve token for the pool" "$L1_RPC_URL" "$token" 'approve(address,uint256)' "$swap" "$pool_tokens"
  tx "approve WUSDC for the pool" "$L1_RPC_URL" "$wusdc" 'approve(address,uint256)' "$swap" "$(wad "$POOL_USDC")"
  tx "pool liquidity" "$L1_RPC_URL" "$swap" 'addLiquidity(bytes32,uint256,uint256)' "$(get pool)" "$pool_tokens" "$(wad "$POOL_USDC")"
  echo "seeded"
  ;;
*)
  echo "say lock or l1" >&2; exit 1 ;;
esac
