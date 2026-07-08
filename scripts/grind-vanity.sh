#!/usr/bin/env bash
# Grind a vanity keypair to use as the program's deploy address (program id).
#
# Usage:  ./scripts/grind-vanity.sh ANSM
#         ./scripts/grind-vanity.sh burn --ignore-case
#
# base58 is case-sensitive and excludes 0 O I l — avoid those characters.
# Rough CPU feasibility: 4 chars ~seconds, 5 ~minutes, 6 wants a GPU grinder
# (e.g. WincerChan/SolVanityCL), 7+ is a slog.
#
# The resulting <PUBKEY>.json is the PROGRAM keypair. It is only needed at
# initial deploy to claim the address; long-term security rests on the UPGRADE
# AUTHORITY, which the deploy runbook (README) burns for immutability.
set -euo pipefail

PREFIX="${1:?usage: grind-vanity.sh <prefix> [--ignore-case]}"
shift || true
mkdir -p target/deploy
echo "Grinding a keypair whose pubkey starts with '${PREFIX}' …"
solana-keygen grind --starts-with "${PREFIX}:1" "$@"
echo
echo "Move the generated <PUBKEY>.json to target/deploy/ansem_buyback-keypair.json,"
echo "then run:  anchor keys sync   (or set declare_id!/Anchor.toml manually)"
