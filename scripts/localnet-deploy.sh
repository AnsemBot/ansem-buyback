#!/usr/bin/env bash
# Build + deploy the program to the running localnet fork, and fund a payer.
# Generates a throwaway program id and syncs declare_id! to it (like anchor keys
# sync). Run ./scripts/localnet-fork.sh in another shell first.
set -euo pipefail
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
cd "$(dirname "$0")/.."

DIR="${LOCALNET_DIR:-./.localnet}"
mkdir -p "$DIR"
solana config set --url http://127.0.0.1:8899 >/dev/null

[ -f "$DIR/program-keypair.json" ] || solana-keygen new --no-bip39-passphrase -s -o "$DIR/program-keypair.json" >/dev/null
[ -f "$DIR/payer.json" ] || solana-keygen new --no-bip39-passphrase -s -o "$DIR/payer.json" >/dev/null
PID=$(solana-keygen pubkey "$DIR/program-keypair.json")
echo "program id: $PID"

# sync declare_id! in source to the deploy keypair, then build
perl -0pi -e "s/declare_id!\(\"[^\"]+\"\)/declare_id!(\"$PID\")/" programs/ansem_buyback/src/lib.rs
cargo-build-sbf --manifest-path programs/ansem_buyback/Cargo.toml 2>&1 | grep -iE "error|Finished"

solana airdrop 500 "$(solana-keygen pubkey "$DIR/payer.json")" --keypair "$DIR/payer.json" >/dev/null
solana program deploy target/deploy/ansem_buyback.so \
  --program-id "$DIR/program-keypair.json" --keypair "$DIR/payer.json"
echo "payer: $(solana-keygen pubkey "$DIR/payer.json") ($(solana balance "$DIR/payer.json"))"
echo "NOTE: declare_id! in lib.rs was set to $PID for this deploy (git checkout to restore the placeholder)."
