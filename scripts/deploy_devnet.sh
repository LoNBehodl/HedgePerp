#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$HOME/.elan/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$HOME/.local/bin:$PATH"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/hedgeperp-target}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

dry_run=false
case "${1:-}" in
  --dry-run) dry_run=true ;;
  "") ;;
  *) echo "Usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

rpc="${HEDGEPERP_DEVNET_RPC:-https://api.devnet.solana.com}"
genesis="$(solana --url "$rpc" genesis-hash)"
if [[ "$genesis" != "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" ]]; then
  echo "Deployment requires a Solana devnet RPC." >&2
  exit 1
fi

export HEDGEPERP_DEVNET_RPC="$rpc"
export HEDGEPERP_PROGRAM_ID="$(awk -F '"' '/^hedgeperp = / { print $2; exit }' Anchor.toml)"
payer="${HEDGEPERP_DEVNET_KEYPAIR:-$HOME/.config/solana/id.json}"
keypair="${HEDGEPERP_PROGRAM_KEYPAIR:-$CARGO_TARGET_DIR/deploy/hedgeperp-keypair.json}"
out="$CARGO_TARGET_DIR/hedgeperp-devnet"
mkdir -p "$out"

cargo build-sbf --manifest-path programs/hedgeperp/Cargo.toml --features devnet --sbf-out-dir "$out"
test -s "$out/hedgeperp.so"
if [[ ! -d node_modules ]]; then npm ci --no-audit --no-fund; fi

if [[ "$dry_run" == false && -f "$payer" ]]; then
  balance="$(solana --url "$rpc" balance --lamports --keypair "$payer" | awk '{print $1}')"
  rent="$(solana --url "$rpc" rent "$(wc -c < "$out/hedgeperp.so")" --lamports | awk '/minimum/ {print $(NF-1)}')"
  if [[ ! "$rent" =~ ^[0-9]+$ ]]; then
    echo "Could not read the devnet program rent." >&2
    exit 1
  fi
  if (( balance > rent + 100000000 )); then
    export HEDGEPERP_DEVNET_KEYPAIR="$payer"
    if [[ ! -f "$keypair" || "$(solana-keygen pubkey "$keypair")" != "$HEDGEPERP_PROGRAM_ID" ]]; then
      echo "Provide the matching program keypair, or generate one and run anchor keys sync before deploying." >&2
      exit 1
    fi
    node scripts/seed_devnet_market.ts --dry-run --check-funds
    solana --url "$rpc" --keypair "$payer" program deploy --program-id "$keypair" "$out/hedgeperp.so"
    exec node --experimental-strip-types scripts/seed_devnet_market.ts
  fi
  echo "Devnet payer does not have the deployment rent and fee balance."
elif [[ "$dry_run" == false ]]; then
  echo "No configured devnet payer keypair was found."
fi

exec node --experimental-strip-types scripts/seed_devnet_market.ts --dry-run
