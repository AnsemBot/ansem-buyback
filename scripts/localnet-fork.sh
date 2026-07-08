#!/usr/bin/env bash
# Start a local validator that FORKS the mainnet accounts the program touches:
# the pump_amm + fee programs, the ANSEM pool, its reserves/config, and the mints.
# This lets you run buyback_and_burn against real pool state with $0 at risk.
#
# Usage:  ./scripts/localnet-fork.sh
# Then in another shell: ./scripts/localnet-deploy.sh && node keeper/test/localnet-buyback.mjs
set -euo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

URL="${MAINNET_RPC:-https://mainnet.helius-rpc.com/?api-key=78574a48-8f0b-4e54-aff1-cd9e12d173e7}"
LEDGER="${LEDGER_DIR:-./.localnet/ledger}"

# Data accounts referenced by pump_amm `buy` for the ANSEM pool (discovered via
# @pump-fun/pump-swap-sdk). Treasury-owned accounts are created at test time.
DATA=(
  FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC  # pool
  ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw  # global_config
  9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump  # ANSEM mint (Token-2022)
  So11111111111111111111111111111111111111112  # WSOL mint
  BmCXK8QFCHgjiqGm7peAtBbZpFPJNsp5fYP5rSRazMS8  # pool_base reserve (ANSEM)
  DaXhQ3pfN3J5dQnXxVU8YqW9bwA3RUVxXvq2iBjTDVt4  # pool_quote reserve (WSOL)
  7hTckgnGnLQR6sdH7YkqFTAA7VwTfYFaZ6EhEsU3saCX  # protocol_fee_recipient
  X5QPJcpph4mBAJDzc4hRziFftSbcygV59kRb2Fu6Je1   # protocol_fee_recipient_ata
  GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR  # pump_amm event_authority
  CQfwrncb67iboVdGB62naWUFUWutuRfizZ3jncGRNTiR  # coin_creator_vault_ata
  C2aFPdENg4A2HQsmrd5rTw5TaYBX5Ku887cWjbFKtZpw  # global_volume_accumulator
  5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx  # fee_config
  8oVgtpGYR2GvCQCVQg8ZcXoYj8qrzfeyimDWE6FTuW9k
  A7hAgCzFw14fejgCp387JUJRMNyz4j89JKnhtKU8piqW
  qkYdTGRPHbWTWuBMz45bCiU6a23axRqf6sBHm9295WY
)
CLONE=()
for a in "${DATA[@]}"; do CLONE+=(--clone "$a"); done

exec solana-test-validator --reset \
  --url "$URL" \
  --clone-upgradeable-program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA \
  --clone-upgradeable-program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ \
  "${CLONE[@]}" \
  --ledger "$LEDGER"
