//! ansem_buyback — a trustless, immutable buyback-and-burn engine for $ANSEM.
//!
//! Design in one breath: launchers point their pump.fun creator fees at this
//! program's treasury PDA. Anyone — permissionlessly — can then crank the
//! pipeline: claim the fees, swap the proceeds into $ANSEM, and BURN the $ANSEM
//! (plus a burn for any ANSEM donated directly). Nothing accumulates. EVERY
//! instruction is permissionless: no withdraw, no admin, no keeper authority,
//! no privileged signer of any kind. The only exit for value that enters the
//! treasury is "converted to ANSEM and destroyed." Compromising the upgrade key
//! is the only risk vector, and the deploy runbook burns it.
//!
//! STATUS: v0 scaffold for devnet iteration + third-party audit. Spots that
//! must be confirmed against live transactions are marked VERIFY-DEVNET.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
    system_instruction,
};

pub mod constants;
pub mod cpi;

use constants::*;
use cpi::*;

// Vanity program id (target/deploy/ansem_buyback-keypair.json).
declare_id!("AnseMvrDzsJs3hGUEMPZku5jn76grMj8eZFM7rKMrPJQ");

// On-chain security.txt (read by explorers). Embedded only in the program binary.
#[cfg(not(feature = "no-entrypoint"))]
solana_security_txt::security_txt! {
    name: "ansem_buyback",
    project_url: "https://github.com/AnsemBot/ansem-buyback",
    contacts: "link:https://github.com/AnsemBot/ansem-buyback/security/advisories/new,link:https://github.com/AnsemBot/ansem-buyback/issues",
    policy: "https://github.com/AnsemBot/ansem-buyback/blob/main/SECURITY.md",
    source_code: "https://github.com/AnsemBot/ansem-buyback",
    preferred_languages: "en",
    auditors: "Automated multi-agent adversarial review only — NOT a professional audit"
}

#[program]
pub mod ansem_buyback {
    use super::*;

    /// Wrap native SOL sitting in the treasury PDA (e.g. bonding-curve creator
    /// fees, which arrive as lamports) into the treasury's WSOL ATA so it can
    /// be spent by the PumpSwap buy. Permissionless. `amount` == 0 wraps the
    /// treasury's entire spendable balance above the rent-exempt minimum.
    pub fn wrap_sol(ctx: Context<WrapSol>, amount: u64) -> Result<()> {
        let treasury = &ctx.accounts.treasury;
        let bump = ctx.bumps.treasury;

        // CRITICAL: the destination is a bare UncheckedAccount, so validate it
        // is the treasury's OWN WSOL ATA before signing a lamport transfer to
        // it — otherwise any caller drains the treasury to an account they own.
        let dst = ctx.accounts.treasury_wsol_ata.to_account_info();
        require_keys_eq!(read_token_owner(&dst)?, treasury.key(), AnsemError::WrongOwner);
        require_keys_eq!(read_token_mint(&dst)?, WSOL_MINT, AnsemError::WrongMint);

        let rent_min = Rent::get()?.minimum_balance(treasury.data_len());
        let spendable = treasury.lamports().saturating_sub(rent_min);
        let to_wrap = if amount == 0 { spendable } else { amount.min(spendable) };
        require!(to_wrap > 0, AnsemError::NothingToWrap);

        // move lamports PDA -> WSOL ATA
        invoke_signed(
            &system_instruction::transfer(treasury.key, ctx.accounts.treasury_wsol_ata.key, to_wrap),
            &[
                treasury.to_account_info(),
                ctx.accounts.treasury_wsol_ata.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[&[TREASURY_SEED, TREASURY_NONCE, &[bump]]],
        )?;

        // sync_native (SPL Token instruction tag 17) so the ATA reflects the SOL
        let sync = Instruction {
            program_id: *ctx.accounts.token_program.key,
            accounts: vec![AccountMeta::new(*ctx.accounts.treasury_wsol_ata.key, false)],
            data: vec![17u8],
        };
        invoke(&sync, &[ctx.accounts.treasury_wsol_ata.to_account_info()])?;

        emit!(Wrapped { amount: to_wrap });
        Ok(())
    }

    /// Claim bonding-curve creator fees into the treasury PDA. `remaining_accounts`
    /// must be pump `collect_creator_fee`'s account list (IDL order), with the
    /// treasury PDA as `creator`. Permissionless — pump does not require the
    /// creator to sign, so this is a plain forwarded invoke.
    pub fn collect_bonding_fee(ctx: Context<PassThrough>) -> Result<()> {
        let ra = ctx.remaining_accounts;
        require!(ra.len() >= 5, AnsemError::MissingAccounts);
        // creator (index 0) must be our treasury PDA — never let fees route elsewhere
        require_keys_eq!(*ra[0].key, ctx.accounts.treasury.key(), AnsemError::WrongCreator);
        pump_collect_creator_fee(ra)
    }

    /// Claim PumpSwap (post-graduation) coin-creator fees into the treasury's
    /// WSOL ATA. `remaining_accounts` == pump_amm `collect_coin_creator_fee`
    /// list (IDL order), with the treasury PDA as `coin_creator`. Permissionless.
    pub fn collect_amm_fee(ctx: Context<PassThrough>) -> Result<()> {
        let ra = ctx.remaining_accounts;
        require!(ra.len() >= 8, AnsemError::MissingAccounts);
        // coin_creator (index 2) must be our treasury PDA
        require_keys_eq!(*ra[2].key, ctx.accounts.treasury.key(), AnsemError::WrongCreator);
        // HIGH: pump_amm does NOT constrain the fee destination (index 5,
        // coin_creator_token_account) to the creator, so a caller could route
        // the swept WSOL to their own account. Pin it to the treasury.
        require_keys_eq!(read_token_owner(&ra[5])?, ctx.accounts.treasury.key(), AnsemError::WrongOwner);
        require_keys_eq!(read_token_mint(&ra[5])?, WSOL_MINT, AnsemError::WrongMint);
        pump_amm_collect_coin_creator_fee(ra)
    }

    /// The core pipeline: spend up to `clip_lamports` of the treasury's WSOL to
    /// buy $ANSEM on its PumpSwap pool, then burn every ANSEM the treasury holds.
    /// Permissionless. The min-out floor is derived from live pool reserves and
    /// haircut by MAX_BUY_SLIPPAGE_BPS; the spend is capped by MAX_CLIP_LAMPORTS.
    /// NOTE: the reserve reference is same-block spot, so this bounds honest
    /// slippage but is NOT sandwich-proof on its own — the clip cap + private
    /// orderflow (Jito) provide that. Worst case is a poor buy that still burns.
    ///
    /// `remaining_accounts` == pump_amm `buy` account list (IDL order).
    /// `clip_lamports` == 0 means "use the whole WSOL balance (up to the cap)".
    pub fn buyback_and_burn(ctx: Context<BuybackAndBurn>, clip_lamports: u64) -> Result<()> {
        let ra = ctx.remaining_accounts;
        require!(ra.len() >= 21, AnsemError::MissingAccounts);
        let treasury_key = ctx.accounts.treasury.key();
        let bump = ctx.bumps.treasury;

        // --- verify the load-bearing accounts of the buy list ---
        require_keys_eq!(*ra[0].key, ANSEM_PUMPSWAP_POOL, AnsemError::WrongPool);
        require_keys_eq!(*ra[1].key, treasury_key, AnsemError::WrongUser);
        require_keys_eq!(*ra[3].key, ANSEM_MINT, AnsemError::WrongMint);
        require_keys_eq!(*ra[4].key, WSOL_MINT, AnsemError::WrongMint);
        // user base/quote ATAs must belong to the treasury
        require_keys_eq!(read_token_owner(&ra[5])?, treasury_key, AnsemError::WrongOwner);
        require_keys_eq!(read_token_mint(&ra[5])?, ANSEM_MINT, AnsemError::WrongMint);
        require_keys_eq!(*ra[5].key, ctx.accounts.treasury_ansem_ata.key(), AnsemError::WrongOwner);
        require_keys_eq!(read_token_owner(&ra[6])?, treasury_key, AnsemError::WrongOwner);
        require_keys_eq!(read_token_mint(&ra[6])?, WSOL_MINT, AnsemError::WrongMint);
        // pool reserve accounts must hold the right mints
        require_keys_eq!(read_token_mint(&ra[7])?, ANSEM_MINT, AnsemError::WrongMint);
        require_keys_eq!(read_token_mint(&ra[8])?, WSOL_MINT, AnsemError::WrongMint);

        // --- size the buy (clamped to the immutable per-crank cap) ---
        let wsol_balance = read_token_amount(&ra[6])?;
        let requested = if clip_lamports == 0 { wsol_balance } else { clip_lamports };
        let quote_in = requested.min(wsol_balance).min(MAX_CLIP_LAMPORTS);
        require!(quote_in > 0, AnsemError::NothingToBuy);

        // expected output from live reserves; min_out is the acceptable-slippage floor
        let base_reserve = read_token_amount(&ra[7])?;
        let quote_reserve = read_token_amount(&ra[8])?;
        let expected = estimate_base_out(quote_in, base_reserve, quote_reserve)?;
        let min_out = (expected as u128)
            .checked_mul((BPS_DENOMINATOR - MAX_BUY_SLIPPAGE_BPS) as u128)
            .and_then(|v| v.checked_div(BPS_DENOMINATOR as u128))
            .ok_or(AnsemError::MathOverflow)? as u64;
        require!(min_out > 0, AnsemError::SlippageTooTight);

        let ansem_before = read_token_amount(&ctx.accounts.treasury_ansem_ata.to_account_info())?;

        // --- swap WSOL -> ANSEM, signed by the treasury PDA. PumpSwap `buy` is
        // exact-base-out. We request `min_out` base (NOT `expected`) and cap the
        // spend at `quote_in`, so the cap carries MAX_BUY_SLIPPAGE_BPS of fee/price
        // headroom: the buy only reverts if delivering min_out costs more than
        // quote_in, i.e. if the live pool fee exceeds ~(assumed + slippage). This
        // is the load-bearing liveness fix — requesting `expected` instead would
        // revert (and permanently strand treasury SOL, since there is no withdraw)
        // the moment the real fee exceeds ASSUMED_POOL_FEE_BPS. Residual WSOL from
        // under-buying is swept by the next crank. ---
        pump_amm_buy(ra, &treasury_key, min_out, quote_in, bump)?;

        let ansem_after = read_token_amount(&ctx.accounts.treasury_ansem_ata.to_account_info())?;
        let received = ansem_after.saturating_sub(ansem_before);
        // at least the min-out floor must have been delivered
        require!(received >= min_out, AnsemError::SlippageExceeded);
        let quote_spent = wsol_balance.saturating_sub(read_token_amount(&ra[6])?);

        // --- burn everything (bought + any residual ANSEM already held) ---
        require!(ansem_after > 0, AnsemError::NothingToBurn);
        spl_burn(
            &ctx.accounts.token_2022_program.to_account_info(),
            &ctx.accounts.treasury_ansem_ata.to_account_info(),
            &ctx.accounts.ansem_mint.to_account_info(),
            &ctx.accounts.treasury.to_account_info(),
            ansem_after,
            bump,
        )?;

        emit!(BoughtAndBurned { quote_spent, ansem_bought: received, ansem_burned: ansem_after });
        Ok(())
    }

    /// Burn any $ANSEM that lands directly in the treasury ATA (e.g. someone
    /// donates ANSEM to be burned rather than routing fees). Permissionless.
    pub fn burn_ansem(ctx: Context<BurnAnsem>) -> Result<()> {
        let bump = ctx.bumps.treasury;
        let amount = read_token_amount(&ctx.accounts.treasury_ansem_ata.to_account_info())?;
        require!(amount > 0, AnsemError::NothingToBurn);
        spl_burn(
            &ctx.accounts.token_2022_program.to_account_info(),
            &ctx.accounts.treasury_ansem_ata.to_account_info(),
            &ctx.accounts.ansem_mint.to_account_info(),
            &ctx.accounts.treasury.to_account_info(),
            amount,
            bump,
        )?;
        emit!(BurnedDirect { amount });
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct WrapSol<'info> {
    /// CHECK: treasury authority PDA (holds native SOL + owns the ATAs)
    #[account(mut, seeds = [TREASURY_SEED, TREASURY_NONCE], bump)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: treasury's WSOL ATA — owner==treasury & mint==WSOL asserted in the handler
    #[account(mut)]
    pub treasury_wsol_ata: UncheckedAccount<'info>,
    /// CHECK: classic SPL token program (WSOL side)
    #[account(address = TOKEN_PROGRAM)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PassThrough<'info> {
    /// CHECK: treasury authority PDA; used only to assert the fee destination
    #[account(seeds = [TREASURY_SEED, TREASURY_NONCE], bump)]
    pub treasury: UncheckedAccount<'info>,
    // remaining_accounts carry the pump / pump_amm collect account list
}

#[derive(Accounts)]
pub struct BuybackAndBurn<'info> {
    /// CHECK: treasury authority PDA (signs the buy + burn)
    #[account(mut, seeds = [TREASURY_SEED, TREASURY_NONCE], bump)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: ANSEM mint (Token-2022), writable for burn
    #[account(mut, address = ANSEM_MINT)]
    pub ansem_mint: UncheckedAccount<'info>,
    /// CHECK: treasury's ANSEM ATA (Token-2022), writable
    #[account(mut)]
    pub treasury_ansem_ata: UncheckedAccount<'info>,
    /// CHECK: Token-2022 program (ANSEM side)
    #[account(address = TOKEN_2022_PROGRAM)]
    pub token_2022_program: UncheckedAccount<'info>,
    // remaining_accounts carry the full pump_amm `buy` account list (IDL order)
}

#[derive(Accounts)]
pub struct BurnAnsem<'info> {
    /// CHECK: treasury authority PDA (burn authority)
    #[account(seeds = [TREASURY_SEED, TREASURY_NONCE], bump)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: ANSEM mint (Token-2022), writable for burn
    #[account(mut, address = ANSEM_MINT)]
    pub ansem_mint: UncheckedAccount<'info>,
    /// CHECK: treasury's ANSEM ATA (Token-2022), writable
    #[account(mut)]
    pub treasury_ansem_ata: UncheckedAccount<'info>,
    /// CHECK: Token-2022 program
    #[account(address = TOKEN_2022_PROGRAM)]
    pub token_2022_program: UncheckedAccount<'info>,
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

#[event]
pub struct Wrapped { pub amount: u64 }
#[event]
pub struct BoughtAndBurned { pub quote_spent: u64, pub ansem_bought: u64, pub ansem_burned: u64 }
#[event]
pub struct BurnedDirect { pub amount: u64 }

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[error_code]
pub enum AnsemError {
    #[msg("token account data too short / malformed")]
    BadTokenAccount,
    #[msg("not enough accounts supplied for the forwarded CPI")]
    MissingAccounts,
    #[msg("fee creator/coin_creator is not the treasury PDA")]
    WrongCreator,
    #[msg("pool is not the canonical ANSEM PumpSwap pool")]
    WrongPool,
    #[msg("buy `user` is not the treasury PDA")]
    WrongUser,
    #[msg("unexpected mint")]
    WrongMint,
    #[msg("token account owner is not the treasury PDA")]
    WrongOwner,
    #[msg("pool reserves are empty")]
    EmptyPool,
    #[msg("nothing to wrap")]
    NothingToWrap,
    #[msg("no WSOL available to buy with")]
    NothingToBuy,
    #[msg("no ANSEM to burn")]
    NothingToBurn,
    #[msg("computed min-out floor is zero")]
    SlippageTooTight,
    #[msg("received less ANSEM than the min-out floor")]
    SlippageExceeded,
    #[msg("arithmetic overflow")]
    MathOverflow,
}
