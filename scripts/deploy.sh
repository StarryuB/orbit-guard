#!/usr/bin/env bash
# Build the contract, fund a testnet key if needed, and deploy.
# Prints the contract ID on the last line.
set -euo pipefail

NETWORK="${NETWORK:-testnet}"
KEY="${KEY:-orbit-test}"
WASM="target/wasm32v1-none/release/orbit_guard.wasm"

command -v stellar >/dev/null || { echo "stellar CLI not found in PATH"; exit 1; }

echo "Building"
stellar contract build >/dev/null 2>&1

if ! stellar keys address "$KEY" >/dev/null 2>&1; then
  echo "Creating and funding key $KEY"
  stellar keys generate "$KEY" --network "$NETWORK" --fund >/dev/null
fi

echo "Deploying to $NETWORK"
CONTRACT_ID=$(stellar contract deploy \
  --wasm "$WASM" \
  --source "$KEY" \
  --network "$NETWORK" 2>/dev/null | tail -1)

echo "$CONTRACT_ID"
