#!/usr/bin/env bash
# Deploys one cross-chain rate token and lists it on the L1.
#
#   source chain   AaveWrapper (shares of an Aave aToken) and SourcePortal (the lock)
#   Fuji C-Chain   HubRelay (CCIP on one side, ICM on the other)
#   L1             L1Portal with its BridgedToken, then the listing: registry, price
#                  feeds, a market against WUSDC, a market against yen, a swap pool
#
# Every step is one plain transaction and is written to a state file, so a run that
# stops half way continues where it stopped. The defaults are Aave's EURS market on
# Ethereum Sepolia.
#
#   DEPLOYER_KEY=0x... SOURCE_RPC_URL=... HUB_RPC_URL=... L1_RPC_URL=... ./script/bridge/deploy.sh
set -euo pipefail

: "${DEPLOYER_KEY:?DEPLOYER_KEY is missing}"
: "${SOURCE_RPC_URL:?SOURCE_RPC_URL is missing}"
: "${HUB_RPC_URL:?HUB_RPC_URL is missing}"
: "${L1_RPC_URL:?L1_RPC_URL is missing}"

here="$(cd "$(dirname "$0")" && pwd)"
contracts="$here/../.."
L1_CHAIN_ID="${L1_CHAIN_ID:-818718}"
addresses="$contracts/../packages/abi/addresses/$L1_CHAIN_ID.json"
[ -f "$addresses" ] || { echo "no deployment for chain $L1_CHAIN_ID: $addresses" >&2; exit 1; }

# ---- what is bridged
SYMBOL="${TOKEN_SYMBOL:-waEURS}"
NAME="${TOKEN_NAME:-Aave Sepolia EURS}"
CURRENCY="${TOKEN_CURRENCY:-EUR}"
# the source chain: Ethereum Sepolia, Aave V3, EURS
SOURCE_POOL="${SOURCE_POOL:-0x6Ae43d3271ff6888e7Fc43Fd7321a503ff738951}"
SOURCE_ASSET="${SOURCE_ASSET:-0x6d906e526a4e2Ca02097BA9d0caA3c382F52278E}"
SOURCE_ATOKEN="${SOURCE_ATOKEN:-0xB20691021F9AcED8631eDaa3c0Cd2949EB45662D}"
SOURCE_ROUTER="${SOURCE_ROUTER:-0x0BF3dE8c5D3e8A2B34D2BEeB17ABfCeBaf363A59}"
SOURCE_SELECTOR="${SOURCE_SELECTOR:-16015286601757825753}"
# the hub: Avalanche Fuji C-Chain
HUB_ROUTER="${HUB_ROUTER:-0xF694E193200268f9a4868e4Aa017A0118C9a8177}"
HUB_SELECTOR="${HUB_SELECTOR:-14767482510784806043}"
MESSENGER="${MESSENGER:-0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf}"
WARP=0x0200000000000000000000000000000000000005
# Chainlink feed on the source chain for the currency's dollar rate. Empty for a dollar token.
# The default is EUR / USD on Ethereum Sepolia.
FX_FEED="${FX_FEED-0x1a81afB8146aeFfCFc5E50e8479e826E7D55b910}"
# AVAX the hub gets for the CCIP fee of returns
HUB_FUNDING="${HUB_FUNDING:-0.5ether}"

# ---- risk parameters of the listing, 18 decimals
MINT_CAP="${MINT_CAP:-1000000000000000000000000}"          # 1,000,000 tokens
DAILY_CAP="${DAILY_CAP:-1000000000000000000000000}"
MAX_JUMP="${MAX_JUMP:-50000000000000000}"                   # 5% per price update
LTV="${LTV:-800000000000000000}"                            # 80%
LLTV="${LLTV:-860000000000000000}"                          # 86%
LIQ_BONUS="${LIQ_BONUS:-50000000000000000}"                 # 5%
WEEKEND_HAIRCUT="${WEEKEND_HAIRCUT:-50000000000000000}"     # 5%
BORROW_CAP_USDC="${BORROW_CAP_USDC:-500000000000000000000000}"
BORROW_CAP_YEN="${BORROW_CAP_YEN:-80000000000000000000000000}"

state="$contracts/../packages/abi/addresses/bridge-$SYMBOL.json"
[ -f "$state" ] || echo '{}' > "$state"

get() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))' "$state" "$1"; }
put() {
  python3 -I -c 'import json,sys
p,k,v=sys.argv[1:4]
d=json.load(open(p)); d[k]=v
open(p,"w").write(json.dumps(d,indent=2)+"\n")' "$state" "$1" "$2"
}
field() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$addresses" "$1"; }
pause() { sleep "${STEP_PAUSE:-2}"; }

# deploy <state key> <rpc> <contract> <constructor args...>
deploy() {
  local key="$1" rpc="$2" contract="$3"; shift 3
  if [ -n "$(get "$key")" ]; then echo "  $key: $(get "$key") (already deployed)"; return; fi
  local out attempt
  # A public RPC behind a load balancer can answer with the nonce of a moment ago.
  for attempt in 1 2 3 4; do
    out=$(cd "$contracts" && forge create "$contract" --rpc-url "$rpc" --private-key "$DEPLOYER_KEY" --broadcast --json --constructor-args "$@" 2>&1) && break
    echo "  $key: attempt $attempt failed: $(echo "$out" | tail -1 | cut -c1-120)" >&2
    [ "$attempt" = 4 ] && exit 1
    sleep 12
  done
  local address tx
  address=$(echo "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["deployedTo"])')
  tx=$(echo "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["transactionHash"])')
  put "$key" "$address"; put "${key}Tx" "$tx"
  echo "  $key: $address"
  pause
}

# once <state key> <rpc> <cast send args...>: a transaction that is sent a single time
once() {
  local key="$1" rpc="$2"; shift 2
  if [ -n "$(get "$key")" ]; then echo "  $key: done"; return; fi
  local out status tx attempt
  for attempt in 1 2 3 4; do
    out=$(cast send --rpc-url "$rpc" --private-key "$DEPLOYER_KEY" --json "$@" 2>&1) && break
    echo "  $key: attempt $attempt failed: $(echo "$out" | tail -1 | cut -c1-120)" >&2
    [ "$attempt" = 4 ] && exit 1
    sleep 12
  done
  status=$(echo "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("status"))')
  tx=$(echo "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("transactionHash"))')
  [ "$status" = "0x1" ] || { echo "  $key: transaction $tx failed, stopping" >&2; exit 1; }
  put "$key" "$tx"
  echo "  $key: $tx"
  pause
}

deployer=$(cast wallet address --private-key "$DEPLOYER_KEY")
# The Warp precompile knows a chain's id. A fork without the precompile gets it from the environment.
HUB_BLOCKCHAIN_ID="${HUB_BLOCKCHAIN_ID:-$(cast call $WARP 'getBlockchainID()(bytes32)' --rpc-url "$HUB_RPC_URL")}"
L1_BLOCKCHAIN_ID="${L1_BLOCKCHAIN_ID:-$(cast call $WARP 'getBlockchainID()(bytes32)' --rpc-url "$L1_RPC_URL")}"
asset_symbol=$(cast call "$SOURCE_ASSET" 'symbol()(string)' --rpc-url "$SOURCE_RPC_URL" | tr -d '"')

put symbol "$SYMBOL"; put name "$NAME"; put currency "$CURRENCY"
put sourceChainId "$(cast chain-id --rpc-url "$SOURCE_RPC_URL")"; put hubChainId "$(cast chain-id --rpc-url "$HUB_RPC_URL")"; put l1ChainId "$L1_CHAIN_ID"
put sourceAsset "$SOURCE_ASSET"; put sourceAToken "$SOURCE_ATOKEN"; put sourcePool "$SOURCE_POOL"
put sourceRouter "$SOURCE_ROUTER"; put hubRouter "$HUB_ROUTER"
# public endpoints the server reads prices and locks from, and the Chainlink feed of the currency
put sourceRpcUrl "${PUBLIC_SOURCE_RPC_URL:-$SOURCE_RPC_URL}"; put hubRpcUrl "${PUBLIC_HUB_RPC_URL:-$HUB_RPC_URL}"
put fxFeed "$FX_FEED"
put hubBlockchainId "$HUB_BLOCKCHAIN_ID"; put l1BlockchainId "$L1_BLOCKCHAIN_ID"

echo "== source chain: wrapper and lock for $asset_symbol"
deploy wrapper "$SOURCE_RPC_URL" src/bridge/AaveWrapper.sol:AaveWrapper \
  "$SOURCE_ATOKEN" "$SOURCE_ASSET" "$SOURCE_POOL" "Wrapped Aave $asset_symbol" "$SYMBOL"
deploy sourcePortal "$SOURCE_RPC_URL" src/bridge/SourcePortal.sol:SourcePortal \
  "$(get wrapper)" "$SOURCE_ROUTER" "$HUB_SELECTOR" "$deployer"

# SKIP_HUB=1 leaves out everything that needs the hub chain, for a first run while the
# deployer has no AVAX there yet. A second run without it finishes the job.
if [ -z "${SKIP_HUB:-}" ]; then
  echo "== Fuji C-Chain: hub"
  deploy hub "$HUB_RPC_URL" src/bridge/HubRelay.sol:HubRelay \
    "$HUB_ROUTER" "$SOURCE_SELECTOR" "$MESSENGER" "$L1_BLOCKCHAIN_ID" "$deployer"

  if [ -z "$(get hubDeployBlock)" ]; then
    # where the server's relayer starts looking for locks
    put hubDeployBlock "$(cast receipt "$(get hubTx)" blockNumber --rpc-url "$HUB_RPC_URL")"
  fi
fi

echo "== L1: mint"
deploy l1Portal "$L1_RPC_URL" src/bridge/L1Portal.sol:L1Portal \
  "$(field registry)" "$MESSENGER" "$HUB_BLOCKCHAIN_ID" "$NAME" "$SYMBOL"
if [ -z "$(get token)" ]; then
  put token "$(cast call "$(get l1Portal)" 'token()(address)' --rpc-url "$L1_RPC_URL")"
fi
token=$(get token)
echo "  token: $token"

if [ -z "${SKIP_HUB:-}" ]; then
  echo "== wiring: each side learns its peers, once"
  once wiredSource "$SOURCE_RPC_URL" "$(get sourcePortal)" 'setHub(address)' "$(get hub)"
  once wiredHub "$HUB_RPC_URL" "$(get hub)" 'setPeers(address,address)' "$(get sourcePortal)" "$(get l1Portal)"
  once wiredL1 "$L1_RPC_URL" "$(get l1Portal)" 'setHub(address)' "$(get hub)"
fi

echo "== L1: listing"
currency_hex=0x$(printf '%s' "$CURRENCY" | xxd -p)
nav_feed=$(cast keccak "nav:$SYMBOL")
fx_feed=0x0000000000000000000000000000000000000000000000000000000000000000
[ "$CURRENCY" = "USD" ] || fx_feed=$(cast keccak "fx:$CURRENCY/USD")
put navFeedId "$nav_feed"; put fxFeedId "$fx_feed"
zero=0x0000000000000000000000000000000000000000

once listed "$L1_RPC_URL" "$(field registry)" \
  'register(address,(address,bytes3,uint8,bool,bool,bool,uint128,uint128,uint128,uint128,uint40,address))' \
  "$token" "($(get l1Portal),$currency_hex,0,false,false,false,$MINT_CAP,0,$DAILY_CAP,0,0,$zero)"
once minterRole "$L1_RPC_URL" "$(field registry)" 'grantRole(bytes32,address)' "$(cast keccak MINTER)" "$(get l1Portal)"
once feeds "$L1_RPC_URL" "$(field priceModule)" \
  'setFeeds(address,(bytes32,bytes32,uint40,uint40,uint40,uint64))' \
  "$token" "($nav_feed,$fx_feed,129600,600,3600,$MAX_JUMP)"
once marketUsdcTx "$L1_RPC_URL" "$(field marketEngine)" \
  'createMarket((address,address,address,uint64,uint64,uint64,uint64,uint64,uint16,uint128,bool,bool))' \
  "($token,$(field wusdc),$(field rateModelUsd),$LTV,$LLTV,$LIQ_BONUS,500000000000000000,$WEEKEND_HAIRCUT,1000,$BORROW_CAP_USDC,false,false)"
once marketYenTx "$L1_RPC_URL" "$(field marketEngine)" \
  'createMarket((address,address,address,uint64,uint64,uint64,uint64,uint64,uint16,uint128,bool,bool))' \
  "($token,$(field yenToken),$(field rateModelJpy),$LTV,$LLTV,$LIQ_BONUS,500000000000000000,$WEEKEND_HAIRCUT,1000,$BORROW_CAP_YEN,false,false)"
once poolTx "$L1_RPC_URL" "$(field swapPool)" 'createPool(address,address,uint16,uint16)' "$token" "$(field wusdc)" 10 50

put marketUsdc "$(cast call "$(field marketEngine)" 'marketId(address,address)(bytes32)' "$token" "$(field wusdc)" --rpc-url "$L1_RPC_URL")"
put marketYen "$(cast call "$(field marketEngine)" 'marketId(address,address)(bytes32)' "$token" "$(field yenToken)" --rpc-url "$L1_RPC_URL")"
put pool "$(cast call "$(field swapPool)" 'poolId(address,address)(bytes32)' "$token" "$(field wusdc)" --rpc-url "$L1_RPC_URL")"

if [ -z "${SKIP_HUB:-}" ]; then
  echo "== Fuji C-Chain: fee balance of the hub"
  once hubFunded "$HUB_RPC_URL" "$(get hub)" --value "$HUB_FUNDING"
fi

echo "deployed, state in $state"
