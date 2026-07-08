//! On-chain constants. Every address here was verified live on mainnet during
//! research (Helius RPC + pump-fun/pump-public-docs IDLs). Anything marked
//! VERIFY-DEVNET must be re-confirmed against a devnet/mainnet transaction
//! before this program is trusted with value.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::pubkey;

// ---------------------------------------------------------------------------
// Target asset — $ANSEM ("The Black Bull")
// ---------------------------------------------------------------------------

/// The $ANSEM mint. NOTE: this is a **Token-2022** mint (not classic SPL),
/// 6 decimals, mint + freeze authority renounced. Verified via getAccountInfo.
pub const ANSEM_MINT: Pubkey = pubkey!("9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump");

/// Canonical pump-native ("graduated") PumpSwap pool ANSEM/SOL.
/// Deeper liquidity actually lives in a Meteora DLMM pool, but the PumpSwap
/// pool is by far the simplest to CPI into and is our on-chain buy venue.
/// Meteora DLMM pool (reference, better price, heavier CPI): 6e7V9eegCHw997T72MxgwwJipZ6GJyZF8NvjkzT1rvpN
pub const ANSEM_PUMPSWAP_POOL: Pubkey = pubkey!("FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC");

// ---------------------------------------------------------------------------
// pump.fun ecosystem program IDs (all verified executable on mainnet)
// ---------------------------------------------------------------------------

/// pump.fun bonding-curve program (creator vaults, `collect_creator_fee`).
pub const PUMP_PROGRAM: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
/// PumpSwap AMM program (post-graduation pools, `buy`, `collect_coin_creator_fee`).
pub const PUMP_AMM_PROGRAM: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
/// pump.fun dynamic-fee program (read by pump/pump_amm at trade time).
pub const PUMP_FEE_PROGRAM: Pubkey = pubkey!("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");

// ---------------------------------------------------------------------------
// SPL / token program IDs
// ---------------------------------------------------------------------------

pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
pub const TOKEN_PROGRAM: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_PROGRAM: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const ATA_PROGRAM: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

// ---------------------------------------------------------------------------
// Instruction discriminators (first 8 bytes), lifted from the live IDLs.
// ---------------------------------------------------------------------------

/// pump `collect_creator_fee` — sweeps a creator's bonding-curve SOL vault to
/// the creator. Creator is NOT a signer → permissionless.
pub const DISC_COLLECT_CREATOR_FEE: [u8; 8] = [20, 22, 86, 123, 198, 28, 219, 132];
/// pump_amm `collect_coin_creator_fee` — sweeps a coin-creator's WSOL vault ATA.
/// coin_creator is NOT a signer → permissionless.
pub const DISC_COLLECT_COIN_CREATOR_FEE: [u8; 8] = [160, 57, 89, 42, 181, 139, 43, 66];
/// pump_amm `buy` — exact-base-out swap; `user` MUST sign (our treasury PDA).
pub const DISC_AMM_BUY: [u8; 8] = [102, 6, 61, 18, 1, 218, 235, 234];

// ---------------------------------------------------------------------------
// PDA seeds
// ---------------------------------------------------------------------------

/// Our program's treasury authority PDA. This single PDA is:
///   1. the `creator` launchers assign fees to,
///   2. the owner of the WSOL / ANSEM / deposited-token ATAs,
///   3. the signer for the PumpSwap buy and the ANSEM burn.
/// It holds no upgrade power and cannot be drained to any wallet — funds can
/// only leave via a swap-into-ANSEM-then-burn path enforced by this program.
pub const TREASURY_SEED: &[u8] = b"treasury";

/// Vanity nonce (ground with scripts/pdagrind) so the treasury PDA — the address
/// launchers set as the 100% fee-share recipient — is `Ansem…` instead of a
/// random-looking PDA. Treasury = PDA([TREASURY_SEED, TREASURY_NONCE], program).
/// For AnseMvr…program this yields Ansem6KgSKByEizCYTz8TSwLaSmYSQ9R33cuU3YZHJiq.
pub const TREASURY_NONCE: &[u8] = &[254, 50, 177, 1, 0, 0, 0, 64];

/// pump creator-vault seed (bonding curve). NB: hyphen.
pub const PUMP_CREATOR_VAULT_SEED: &[u8] = b"creator-vault";
/// pump_amm creator-vault seed (AMM). NB: underscore — DIFFERENT bytes.
pub const PUMP_AMM_CREATOR_VAULT_SEED: &[u8] = b"creator_vault";
/// pump / pump_amm self-CPI event-authority seed.
pub const EVENT_AUTHORITY_SEED: &[u8] = b"__event_authority";

// ---------------------------------------------------------------------------
// Safety rails (immutable — compiled in, no admin can change them)
// ---------------------------------------------------------------------------

/// Haircut applied to the exact-base-out buy request, in basis points. Because
/// the buy passes `min_out` (= expected * (1 - this)) as base_amount_out with the
/// WSOL balance as the spend cap, THIS is the real spend-side headroom: the buy
/// tolerates a live pool fee up to roughly (ASSUMED_POOL_FEE_BPS + this) before
/// it would revert. It is NOT sandwich protection — the reference is the pool's
/// own same-tx spot reserves, so a sandwicher moves the bound with the reserves;
/// sandwich resistance comes only from the small clip cap below (+ private
/// orderflow). The terminal action is a burn, so the worst case is a suboptimal
/// buy, never a drain to an attacker.
pub const MAX_BUY_SLIPPAGE_BPS: u64 = 300; // 3.0%

/// Hard ceiling on how much WSOL a single `buyback_and_burn` may spend. Kept
/// small so one crank's price impact on the ANSEM pool is far below an MEV bot's
/// round-trip pump fees (~1% each side), making a sandwich unprofitable rather
/// than merely bounded. Immutable; the keeper simply cranks more often. `0` and
/// oversized clips are clamped to this.
pub const MAX_CLIP_LAMPORTS: u64 = 5 * 1_000_000_000; // 5 SOL

/// Assumed total PumpSwap fee (protocol + creator + lp) used to estimate output
/// from reserves. Conservatively HIGH: over-estimating only under-buys slightly
/// (residual swept next crank), while under-estimating would make the exact-out
/// buy revert. Live total fee is ~0.3%; 2% leaves large permanent headroom so a
/// dynamic-fee spike cannot brick the (immutable) buyback.
pub const ASSUMED_POOL_FEE_BPS: u64 = 200; // 2.0%

pub const BPS_DENOMINATOR: u64 = 10_000;
