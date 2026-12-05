#!/usr/bin/env bash
# The same seeding as Seed.s.sol, one transaction at a time.
#
# forge script simulates against the chain and fetches state in bursts. The managed
# testnet RPC of Builder Console answers bursts with 429, and the script dies half way.
# This sends plain transactions with a pause in between, which the RPC accepts.
#
#   RPC_URL=... CHAIN_ID=... DEPLOYER_KEY=... [SEED_LIQUIDATOR=0x...] ./script/seed-sequential.sh
#
# Amounts are whole tokens and can be overridden like in Seed.s.sol:
#   SEED_POOL_LIRA SEED_POOL_USDC SEED_POOL_YEN SEED_LEND_USDC SEED_LEND_YEN
#   SEED_LIQUIDATOR_USDC SEED_LIQUIDATOR_YEN
set -euo pipefail

: "${RPC_URL:?RPC_URL is missing}"
: "${CHAIN_ID:?CHAIN_ID is missing}"
: "${DEPLOYER_KEY:?DEPLOYER_KEY is missing}"

here="$(cd "$(dirname "$0")" && pwd)"
addresses="$here/../../packages/abi/addresses/$CHAIN_ID.json"
[ -f "$addresses" ] || { echo "no deployment for chain $CHAIN_ID: $addresses" >&2; exit 1; }

field() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$addresses" "$1"; }
wei() { python3 -I -c 'import sys; print(int(sys.argv[1]) * 10**18)' "$1"; }
sum() { python3 -I -c 'import sys; print(sum(int(x) for x in sys.argv[1:]))' "$@"; }

WUSDC=$(field wusdc); LIRA=$(field liraToken); YEN=$(field yenToken)
ENGINE=$(field marketEngine); POOL=$(field swapPool)
MARKET_USDC=$(field marketLiraUsdc); MARKET_YEN=$(field marketLiraYen)
POOL_LIRA=$(field poolLira); POOL_YEN=$(field poolYen)

pool_lira=$(wei "${SEED_POOL_LIRA:-4000000}")
pool_usdc=$(wei "${SEED_POOL_USDC:-80000}")
pool_yen=$(wei "${SEED_POOL_YEN:-20000000}")
lend_usdc=$(wei "${SEED_LEND_USDC:-200000}")
lend_yen=$(wei "${SEED_LEND_YEN:-40000000}")
liquidator="${SEED_LIQUIDATOR:-}"
liq_usdc=0; liq_yen=0
if [ -n "$liquidator" ]; then
  liq_usdc=$(wei "${SEED_LIQUIDATOR_USDC:-20000}")
  liq_yen=$(wei "${SEED_LIQUIDATOR_YEN:-3000000}")
fi

deployer=$(cast wallet address --private-key "$DEPLOYER_KEY")
wrap=$(sum "$pool_usdc" "$pool_usdc" "$lend_usdc")
yen_total=$(sum "$pool_yen" "$lend_yen" "$liq_yen")

step=0
tx() {
  step=$((step + 1))
  local label="$1"; shift
  local status
  status=$(cast send --rpc-url "$RPC_URL" --private-key "$DEPLOYER_KEY" --json "$@" \
    | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("status"))')
  echo "$step. $label: $status"
  [ "$status" = "0x1" ] || { echo "transaction failed, stopping" >&2; exit 1; }
  sleep "${SEED_PAUSE:-2}"
}

tx "wrap native USDC"            "$WUSDC" "deposit()" --value "$wrap"
tx "mint rate tokens"            "$LIRA" "mint(address,uint256)" "$deployer" "$pool_lira"
tx "mint yen"                    "$YEN" "mint(address,uint256)" "$deployer" "$yen_total"
tx "approve WUSDC for the pool"  "$WUSDC" "approve(address,uint256)" "$POOL" "$(sum "$pool_usdc" "$pool_usdc")"
tx "approve rate tokens"         "$LIRA" "approve(address,uint256)" "$POOL" "$pool_lira"
tx "approve yen for the pool"    "$YEN" "approve(address,uint256)" "$POOL" "$pool_yen"
tx "liquidity, lira pool"        "$POOL" "addLiquidity(bytes32,uint256,uint256)" "$POOL_LIRA" "$pool_lira" "$pool_usdc"
tx "liquidity, yen pool"         "$POOL" "addLiquidity(bytes32,uint256,uint256)" "$POOL_YEN" "$pool_yen" "$pool_usdc"
tx "approve WUSDC for lending"   "$WUSDC" "approve(address,uint256)" "$ENGINE" "$lend_usdc"
tx "approve yen for lending"     "$YEN" "approve(address,uint256)" "$ENGINE" "$lend_yen"
tx "lend WUSDC"                  "$ENGINE" "supply(bytes32,uint256,address)" "$MARKET_USDC" "$lend_usdc" "$deployer"
tx "lend yen"                    "$ENGINE" "supply(bytes32,uint256,address)" "$MARKET_YEN" "$lend_yen" "$deployer"
if [ -n "$liquidator" ]; then
  tx "yen for the liquidator"         "$YEN" "transfer(address,uint256)" "$liquidator" "$liq_yen"
  tx "native USDC for the liquidator" "$liquidator" --value "$liq_usdc"
fi
echo "seeded"
