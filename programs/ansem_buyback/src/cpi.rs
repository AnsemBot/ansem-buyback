//! Hand-rolled CPI into the pump.fun programs.
//!
//! We build the raw `Instruction`s ourselves (rather than via anchor codegen)
//! so the account ordering is explicit and auditable against the IDLs. The
//! keeper assembles the concrete account list — because deriving every pump
//! PDA (fee_config, volume accumulators, protocol-fee ATAs) is fiddly and the
//! official SDK already does it — and passes it in as `remaining_accounts`.
//! This module only *verifies* the load-bearing accounts and forwards the call.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
};

use crate::constants::*;
use crate::AnsemError;

/// Read the `amount` (u64 LE at offset 64) out of an SPL / Token-2022 token
/// account. Layout is identical for both for the first 72 bytes.
pub fn read_token_amount(ai: &AccountInfo) -> Result<u64> {
    let data = ai.try_borrow_data()?;
    require!(data.len() >= 72, AnsemError::BadTokenAccount);
    let mut buf = [0u8; 8];
    buf.copy_from_slice(&data[64..72]);
    Ok(u64::from_le_bytes(buf))
}

/// Read the `mint` (32 bytes at offset 0) of an SPL / Token-2022 token account.
pub fn read_token_mint(ai: &AccountInfo) -> Result<Pubkey> {
    let data = ai.try_borrow_data()?;
    require!(data.len() >= 32, AnsemError::BadTokenAccount);
    Pubkey::try_from(&data[0..32]).map_err(|_| AnsemError::BadTokenAccount.into())
}

/// Read the `owner` (32 bytes at offset 32) of an SPL / Token-2022 token account.
pub fn read_token_owner(ai: &AccountInfo) -> Result<Pubkey> {
    let data = ai.try_borrow_data()?;
    require!(data.len() >= 64, AnsemError::BadTokenAccount);
    Pubkey::try_from(&data[32..64]).map_err(|_| AnsemError::BadTokenAccount.into())
}

/// Constant-product output estimate: given a quote-in amount and current pool
/// reserves, return the base tokens out, minus an assumed pool fee. This is the
/// on-chain floor used to bound the PumpSwap buy — NOT an exact replica of the
/// pump fee schedule. VERIFY-DEVNET before trusting with size.
pub fn estimate_base_out(quote_in: u64, base_reserve: u64, quote_reserve: u64) -> Result<u64> {
    require!(base_reserve > 0 && quote_reserve > 0, AnsemError::EmptyPool);
    // apply fee to the input
    let quote_in_after_fee = (quote_in as u128)
        .checked_mul((BPS_DENOMINATOR - ASSUMED_POOL_FEE_BPS) as u128)
        .and_then(|v| v.checked_div(BPS_DENOMINATOR as u128))
        .ok_or(AnsemError::MathOverflow)?;
    // x*y=k: out = base_reserve - (base_reserve*quote_reserve)/(quote_reserve+in)
    let k = (base_reserve as u128)
        .checked_mul(quote_reserve as u128)
        .ok_or(AnsemError::MathOverflow)?;
    let new_quote = (quote_reserve as u128)
        .checked_add(quote_in_after_fee)
        .ok_or(AnsemError::MathOverflow)?;
    let new_base = k.checked_div(new_quote).ok_or(AnsemError::MathOverflow)?;
    let out = (base_reserve as u128)
        .checked_sub(new_base)
        .ok_or(AnsemError::MathOverflow)?;
    Ok(out as u64)
}

/// Forward a PumpSwap `buy` using the exact account list handed in by the
/// keeper (must already be in IDL order), signing as the treasury PDA.
///
/// `accounts` is the full account slice for pump_amm::buy. We do not reorder it
/// — the caller is responsible for correct order, and the instruction reverts
/// on-chain if it is wrong. `base_amount_out` is our program-computed min ANSEM;
/// `max_quote_amount_in` caps WSOL spent.
pub fn pump_amm_buy<'info>(
    accounts: &[AccountInfo<'info>],
    treasury_key: &Pubkey,
    base_amount_out: u64,
    max_quote_amount_in: u64,
    treasury_bump: u8,
) -> Result<()> {
    // args layout: disc(8) | base_amount_out u64 | max_quote_amount_in u64 | track_volume OptionBool(1)
    let mut data = Vec::with_capacity(8 + 8 + 8 + 1);
    data.extend_from_slice(&DISC_AMM_BUY);
    data.extend_from_slice(&base_amount_out.to_le_bytes());
    data.extend_from_slice(&max_quote_amount_in.to_le_bytes());
    data.push(0); // track_volume = None/false

    // The `user` account (== treasury PDA) must be marked signer so pump_amm
    // accepts our invoke_signed signature. remaining_accounts arrive with
    // is_signer=false (a PDA can't sign the outer tx), so force it here.
    let metas: Vec<AccountMeta> = accounts
        .iter()
        .map(|ai| AccountMeta {
            pubkey: *ai.key,
            is_signer: ai.is_signer || ai.key == treasury_key,
            is_writable: ai.is_writable,
        })
        .collect();

    let ix = Instruction {
        program_id: PUMP_AMM_PROGRAM,
        accounts: metas,
        data,
    };
    invoke_signed(&ix, accounts, &[&[TREASURY_SEED, TREASURY_NONCE, &[treasury_bump]]])?;
    Ok(())
}

/// Burn `amount` tokens from `token_account` of `mint`, signed by the treasury
/// PDA authority. Works for classic SPL and Token-2022 (Burn = tag 8 in both).
pub fn spl_burn<'info>(
    token_program: &AccountInfo<'info>,
    token_account: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
    treasury_bump: u8,
) -> Result<()> {
    let mut data = Vec::with_capacity(9);
    data.push(8u8); // Burn
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: *token_program.key,
        accounts: vec![
            AccountMeta::new(*token_account.key, false),
            AccountMeta::new(*mint.key, false),
            AccountMeta::new_readonly(*authority.key, true),
        ],
        data,
    };
    invoke_signed(
        &ix,
        &[token_account.clone(), mint.clone(), authority.clone()],
        &[&[TREASURY_SEED, TREASURY_NONCE, &[treasury_bump]]],
    )?;
    Ok(())
}

/// Forward a pump `collect_creator_fee` (bonding-curve SOL vault → treasury).
/// Permissionless: no PDA signature required, plain `invoke`.
pub fn pump_collect_creator_fee<'info>(accounts: &[AccountInfo<'info>]) -> Result<()> {
    let metas: Vec<AccountMeta> = accounts
        .iter()
        .map(|ai| AccountMeta {
            pubkey: *ai.key,
            is_signer: ai.is_signer,
            is_writable: ai.is_writable,
        })
        .collect();
    let ix = Instruction {
        program_id: PUMP_PROGRAM,
        accounts: metas,
        data: DISC_COLLECT_CREATOR_FEE.to_vec(),
    };
    invoke(&ix, accounts)?;
    Ok(())
}

/// Forward a pump_amm `collect_coin_creator_fee` (AMM WSOL vault → treasury ATA).
/// Permissionless: no PDA signature required, plain `invoke`.
pub fn pump_amm_collect_coin_creator_fee<'info>(accounts: &[AccountInfo<'info>]) -> Result<()> {
    let metas: Vec<AccountMeta> = accounts
        .iter()
        .map(|ai| AccountMeta {
            pubkey: *ai.key,
            is_signer: ai.is_signer,
            is_writable: ai.is_writable,
        })
        .collect();
    let ix = Instruction {
        program_id: PUMP_AMM_PROGRAM,
        accounts: metas,
        data: DISC_COLLECT_COIN_CREATOR_FEE.to_vec(),
    };
    invoke(&ix, accounts)?;
    Ok(())
}
