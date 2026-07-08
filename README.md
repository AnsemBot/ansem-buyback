# ansemfees — a trustless $ANSEM buyback-and-burn engine

An on-chain Solana program (+ permissionless keeper) that turns pump.fun
creator fees into **burned $ANSEM**.

Launchers point their Ansem-derivative coins' creator fees at this program's
treasury. **Anyone** can then crank the pipeline: **claim the fees → swap the
proceeds into $ANSEM → burn the $ANSEM** (plus a burn for any ANSEM donated
directly). Nothing accumulates. **Every instruction is permissionless** — no
withdraw, no admin, no keeper authority, no privileged signer of any kind. The
only way value leaves the treasury is converted-to-ANSEM-and-destroyed. That is
the whole design, and it is what makes it safe to point strangers' money at.

> Why burn instead of hold? Ansem asked people to *stop sending him supply* and
> instead "airdrop to all holders." A buyback-and-burn benefits **every** holder
> pro-rata via supply reduction, needs no custodian, and can't be rugged —
> there's nothing to run off with. See [Alternatives](#alternative-airdrop-to-holders)
> if you'd rather distribute than burn.

> **Status: deployed to mainnet + full pipeline proven, still unaudited.**
> Live at `AnseMvrDzsJs3hGUEMPZku5jn76grMj8eZFM7rKMrPJQ`. The complete flow has
> been run end-to-end on mainnet — a real coin created with the treasury as
> creator, traded to generate real fees, then `collect → wrap → buyback → burn`,
> measurably reducing ANSEM supply. It is **not audited** and the upgrade
> authority is still a throwaway key, so **do not route significant real fees to
> it yet** — get an audit and rotate/burn the upgrade authority first. Not
> affiliated with or endorsed by Ansem — see [Disclaimers](#disclaimers).

---

## How it works

```
                    ┌─────────────────────────────────────────────┐
  derivative coins  │            ansem_buyback program            │
  (creator = ─────► │  treasury PDA  ["treasury"]  (keyless)      │
   treasury PDA)    │   • holds native SOL + WSOL only            │
                    │   • the ONLY exit is swap→ANSEM→burn         │
  donated ANSEM ──► │                                             │
                    │  instructions — ALL permissionless:         │
                    │   collect_bonding_fee   pump  → SOL          │
                    │   collect_amm_fee       PumpSwap → WSOL       │
                    │   wrap_sol              SOL → WSOL           │
                    │   buyback_and_burn      WSOL → ANSEM → 🔥     │
                    │   burn_ansem            donated ANSEM → 🔥    │
                    └─────────────────────────────────────────────┘
     off-chain keeper (anyone can run it) just triggers the cranks on a timer
```

**How the fee flow works (fully trustless & permissionless).** pump.fun's creator
vault is keyed *per creator, not per coin* — so every coin that names the
treasury PDA as its `creator` drains into one shared vault. `collect_*` sweep
that vault into the treasury (pump doesn't require the creator to sign, so this
is permissionless), pinning the destination to the treasury's own accounts. Then
`buyback_and_burn` buys ANSEM from its PumpSwap pool with an **on-chain,
reserve-derived min-out** (bounded by `MAX_BUY_SLIPPAGE_BPS`, capped per crank by
`MAX_CLIP_LAMPORTS`) and burns it. No off-chain party decides the price or holds
a key; a keeper only *triggers* the crank, and any wallet can be that keeper.

> **Selling arbitrary "beta coin" supply is intentionally NOT supported.** It
> can't be done trustlessly on-chain (an illiquid coin has no price oracle, so a
> permissionless sell is drainable and a gated one needs a trusted keeper). To
> keep the whole program permissionless and transparent, it only handles creator
> fees (SOL/WSOL) plus directly-donated ANSEM. Don't send other tokens to the
> treasury — there's no instruction to move them, so they'd be stranded.

## Verified addresses (mainnet)

| What | Address |
|---|---|
| $ANSEM mint (**Token-2022**, 6 dp, authorities renounced) | `9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump` |
| ANSEM PumpSwap pool (on-chain buy venue) | `FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC` |
| ANSEM Meteora DLMM pool (deeper liquidity; possible future buy venue) | `6e7V9eegCHw997T72MxgwwJipZ6GJyZF8NvjkzT1rvpN` |
| pump.fun bonding-curve program | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` |
| PumpSwap (pump_amm) program | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` |
| pump.fun fee program | `pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ` |

## Repo layout

```
programs/ansem_buyback/src/
  lib.rs         instructions, accounts, events, errors
  constants.rs   verified addresses, seeds, discriminators, safety rails
  cpi.rs         hand-rolled pump/pump_amm CPI + token reads + burn + AMM math
keeper/src/
  config.ts      addresses + PDA derivations
  ix.ts          builds this program's instructions (anchor discriminators)
  pumpswap.ts    assembles the PumpSwap `buy` account list (uses pump SDK)
  crank.ts       the permissionless loop; addresses.ts prints launcher info
keeper/test/localnet-buyback.mjs   end-to-end buyback+burn test on a mainnet fork
scripts/
  grind-vanity.sh       grind a vanity program id
  localnet-fork.sh      start a validator forking the pump programs + ANSEM pool
  localnet-deploy.sh    build + deploy to the fork
```

## For coin launchers — how to route fees here (proven on mainnet)

The intended path uses pump.fun's built-in **"share creator fees"** feature:

1. Create your coin normally on the pump.fun frontend.
2. In **Share creator fees**, add the treasury PDA as a shareholder at **100%**:
   `Ansem6KgSKByEizCYTz8TSwLaSmYSQ9R33cuU3YZHJiq`
   (the deployed instance's treasury — use `npm run addresses` for your own).
   Use the treasury **PDA**, not the program id (the program is executable and
   pump rejects executable recipients).
3. Optionally **revoke the fee-sharing authority** to lock the 100%→treasury
   split permanently (otherwise you can later change it).

On-chain this creates a `SharingConfig` and rebinds the coin's creator to that
config's PDA. Fees accrue to the config's vault; anyone can crank pump's
permissionless `distribute_creator_fees` to push the treasury's 100% share
(native SOL) to the treasury, which the keeper then converts to burned ANSEM.

> Two mechanisms, both supported. The above (fee-sharing, treasury as a
> shareholder) is the natural frontend flow and is **proven end-to-end on
> mainnet**. The program's `collect_bonding_fee`/`collect_amm_fee` instructions
> instead support the *direct-creator* model (treasury set as the coin's actual
> `creator` via the SDK). Under fee-sharing the collect instructions don't apply
> — the keeper cranks `distribute_creator_fees` instead (see `keeper/src/crank.ts`,
> `FEE_SOURCE_MINTS`). No on-chain change is needed to support fee-sharing; the
> `wrap_sol → buyback_and_burn` half consumes the distributed SOL directly.

## Build, deploy, verify (runbook)

```bash
# 0. install the Anchor CLI if you want `anchor` conveniences (optional —
#    the program builds with the Solana toolchain directly):
#    cargo install --git https://github.com/coral-xyz/anchor avm && avm install 0.31.1

# 1. grind a vanity program id (optional)
./scripts/grind-vanity.sh ANSM
mv ANSM*.json target/deploy/ansem_buyback-keypair.json
#    then set declare_id! (lib.rs) + Anchor.toml to the new pubkey

# 2. build the SBF program
cargo build-sbf            # or: anchor build

# 3. deploy to DEVNET first and run the checklist below
solana program deploy --url devnet \
  --program-id target/deploy/ansem_buyback-keypair.json \
  target/deploy/ansem_buyback.so

# 4. once verified on devnet + audited, deploy to mainnet, then MAKE IMMUTABLE:
solana program set-upgrade-authority <PROGRAM_ID> --final
#    (or transfer to a Squads multisig instead of --final if you chose that)
```

### Read-only mainnet verification — DONE (2026-07-07)

Confirmed live via RPC + simulation (no funds, no key):
- Pool `FnzKY6x7…L3CC` is pump_amm-owned; base_mint=ANSEM, quote_mint=WSOL; reserve
  accounts read correctly at offset 64 (incl. the Token-2022 ANSEM reserve).
- ANSEM is Token-2022, 6 dp, mint+freeze authorities renounced.
- `estimate_base_out` produces sane numbers vs live reserves (~226 ANSEM/SOL).
- **Permissionless collect CONFIRMED**: a simulated `collect_creator_fee` with
  `creator` as a NON-signer reached the program's business logic without any
  missing-signature error — so the crank does not need the creator to sign.

### Localnet mainnet-fork test — PASSING (2026-07-07)

`buyback_and_burn` was run end-to-end against a `solana-test-validator` that
forks the real pump programs + ANSEM pool (see `scripts/localnet-fork.sh`,
`scripts/localnet-deploy.sh`, `keeper/test/localnet-buyback.mjs`) — **zero real
funds**. It bought real (cloned) ANSEM through the pump_amm `buy` CPI signed by
the treasury PDA and burned it, and **ANSEM total supply measurably decreased**.
This validates the previously-untested pieces: the SDK buy-account assembly, the
CPI + `invoke_signed`, the reserve-bounded exact-base-out buy, and the Token-2022
burn. To reproduce:

```bash
./scripts/localnet-fork.sh                 # shell 1: forked validator
./scripts/localnet-deploy.sh               # shell 2: build + deploy locally
node keeper/test/localnet-buyback.mjs      # -> "PASS: buyback-and-burn reduced ANSEM supply"
```

Still to exercise on devnet: `collect_coin_creator_fee` (AMM) with real accrued
fees (shares the confirmed non-signer pattern, but hasn't been run against a real
fee balance).

### Devnet checklist (remaining `VERIFY-*` items)

1. **Sharing-config edge case.** The simulation revealed a creator whose vault was
   *migrated to a fee-sharing config* returns error 6050 and needs
   `pump:distribute_creator_fees`, not `collect_creator_fee`. Our treasury is a
   plain creator (no sharing config) so `collect_*` applies — but if a launcher
   ever routes fees via a sharing config with the treasury as a shareholder,
   add a `distribute_creator_fees` path.
2. **Fee math.** Tune `ASSUMED_POOL_FEE_BPS` / `MAX_BUY_SLIPPAGE_BPS` against the
   live PumpSwap fee tiers (read `FeeConfig` from the fee program).
3. **AMM collect end-to-end.** Confirm `collect_coin_creator_fee` with real
   accrued fees lands them in the treasury WSOL ATA.

(The buy-account assembly, reserve-bounded buy, and Token-2022 burn are already
proven — see the localnet fork test above.)

## Run the keeper (anyone can)

```bash
cd keeper && npm i
export PROGRAM_ID=<your_program_id>
export KEEPER_KEYPAIR=~/.config/solana/id.json   # pays tx fees only — no special authority
export RPC_URL=https://mainnet.helius-rpc.com/?api-key=...
npm run crank        # loop; or `npm run crank:once`
```

The keeper is a convenience, not an authority: every instruction it sends is
permissionless, so any wallet could send the same transactions with the same
effect. (Tune `MAX_CLIP_LAMPORTS` in `constants.rs` before `cargo build-sbf`.)

## Security & trust

This program was put through an adversarial multi-agent review (four hostile
lenses + independent verification of every finding). It found — and this repo
fixes — a critical `wrap_sol` SOL-drain (destination was unchecked) and a
high-severity `collect_amm_fee` fee-theft (fee destination was unchecked). The
one leg the review found fundamentally un-trustless (the arbitrary-token
`liquidate` sell) has since been **removed entirely**, so the program is now
fully permissionless. Current posture:

- **No custody, no admin, no keeper authority.** Every instruction is
  permissionless; none moves treasury value to any wallet. The upgrade authority
  is the only privileged key — the runbook burns it (`--final`) for immutability.
- **Validated destinations.** `wrap_sol` and `collect_amm_fee` assert their
  destination is the treasury's own token account (owner + mint), so fees/SOL
  can't be redirected to a caller.
- **Bounded buy leg.** `buyback_and_burn` derives min-out from live reserves and
  caps each crank at `MAX_CLIP_LAMPORTS`. Honest caveat: the reserve reference
  is same-block spot, so this bounds honest slippage but is not sandwich-proof
  alone — the clip cap + Jito private orderflow provide that. The terminal
  action is a burn, so the worst case is a poor buy, not a drain to an attacker.
- **`VERIFY-DEVNET` items remain** (see the checklist) and this is **still
  unaudited** — get a professional audit before mainnet value.

## Alternative: airdrop to holders

If you prefer Ansem's literal suggestion (distribute, don't burn), swap the burn
sink for a **Merkle distributor** (Jito's `distributor` is the standard):
snapshot ANSEM holders (Helius DAS `getTokenAccounts`), build a tree, publish the
root, let holders claim. Keeps on-chain cost flat regardless of holder count and
pushes ATA rent onto claimers. Say the word and this repo can grow that variant.

## Disclaimers

Not affiliated with, endorsed by, or operated by Ansem. The $ANSEM coin was
launched by an anonymous third party. This is unaudited experimental software;
routing fees to it is at your own risk. Soliciting others to
contribute value to an automated converter may carry securities/AML obligations
depending on jurisdiction and how it is promoted — get legal advice before
promoting it publicly.
