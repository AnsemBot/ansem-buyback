import { createHash } from "crypto";
import { PublicKey, TransactionInstruction, SystemProgram } from "@solana/web3.js";
import {
  PROGRAM_ID,
  PUMP_PROGRAM,
  PUMP_AMM_PROGRAM,
  ANSEM_MINT,
  WSOL_MINT,
  TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
  SYSTEM_PROGRAM,
  eventAuthority,
  pumpCreatorVault,
  pumpAmmCreatorVaultAuthority,
  ata,
  treasuryAccounts,
} from "./config";

// Anchor instruction discriminator = sha256("global:<name>")[0..8]
function disc(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}
function u64(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}
type Meta = { pubkey: PublicKey; isSigner: boolean; isWritable: boolean };
const w = (pubkey: PublicKey): Meta => ({ pubkey, isSigner: false, isWritable: true });
const r = (pubkey: PublicKey): Meta => ({ pubkey, isSigner: false, isWritable: false });

// ---------------------------------------------------------------------------
// collect_bonding_fee — sweep a coin's bonding-curve creator SOL into treasury
// remaining_accounts = pump `collect_creator_fee` list (creator = treasury PDA)
// ---------------------------------------------------------------------------
export function collectBondingFeeIx(): TransactionInstruction {
  const { treasury } = treasuryAccounts();
  const [creatorVault] = pumpCreatorVault(treasury);
  const [evt] = eventAuthority(PUMP_PROGRAM);
  const keys: Meta[] = [
    r(treasury), // ctx.treasury (asserted == creator)
    // ---- pump collect_creator_fee remaining_accounts (IDL order) ----
    w(treasury), // creator
    w(creatorVault), // creator_vault
    r(SYSTEM_PROGRAM),
    r(evt), // event_authority
    r(PUMP_PROGRAM), // program
  ];
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: disc("collect_bonding_fee") });
}

// ---------------------------------------------------------------------------
// collect_amm_fee — sweep a coin's PumpSwap coin-creator WSOL into treasury ATA
// remaining_accounts = pump_amm `collect_coin_creator_fee` list
// ---------------------------------------------------------------------------
export function collectAmmFeeIx(): TransactionInstruction {
  const { treasury, wsolAta } = treasuryAccounts();
  const [vaultAuth] = pumpAmmCreatorVaultAuthority(treasury);
  const vaultAta = ata(vaultAuth, WSOL_MINT, TOKEN_PROGRAM);
  const [evt] = eventAuthority(PUMP_AMM_PROGRAM);
  const keys: Meta[] = [
    r(treasury), // ctx.treasury (asserted == coin_creator)
    // ---- pump_amm collect_coin_creator_fee remaining_accounts (IDL order) ----
    r(WSOL_MINT), // quote_mint
    r(TOKEN_PROGRAM), // quote_token_program
    r(treasury), // coin_creator
    r(vaultAuth), // coin_creator_vault_authority
    w(vaultAta), // coin_creator_vault_ata
    w(wsolAta), // coin_creator_token_account (destination)
    r(evt),
    r(PUMP_AMM_PROGRAM),
  ];
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: disc("collect_amm_fee") });
}

// ---------------------------------------------------------------------------
// wrap_sol — native SOL in treasury PDA -> treasury WSOL ATA (amount 0 = all)
// ---------------------------------------------------------------------------
export function wrapSolIx(amount = 0n): TransactionInstruction {
  const { treasury, wsolAta } = treasuryAccounts();
  const keys: Meta[] = [w(treasury), w(wsolAta), r(TOKEN_PROGRAM), r(SYSTEM_PROGRAM)];
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys,
    data: Buffer.concat([disc("wrap_sol"), u64(amount)]),
  });
}

// ---------------------------------------------------------------------------
// buyback_and_burn — WSOL -> ANSEM (PumpSwap) then burn ANSEM (clip 0 = all)
// `buyAccounts` MUST be pump_amm `buy`'s account list in IDL order, assembled
// by the pump SDK (see pumpswap.ts). user == treasury PDA.
// ---------------------------------------------------------------------------
export function buybackAndBurnIx(buyAccounts: Meta[], clipLamports = 0n): TransactionInstruction {
  const { treasury, ansemAta } = treasuryAccounts();
  const keys: Meta[] = [
    w(treasury),
    w(ANSEM_MINT),
    w(ansemAta),
    r(TOKEN_2022_PROGRAM),
    ...buyAccounts, // remaining_accounts
  ];
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys,
    data: Buffer.concat([disc("buyback_and_burn"), u64(clipLamports)]),
  });
}

// ---------------------------------------------------------------------------
// burn_ansem — burn any ANSEM sitting directly in the treasury ATA
// ---------------------------------------------------------------------------
export function burnAnsemIx(): TransactionInstruction {
  const { treasury, ansemAta } = treasuryAccounts();
  const keys: Meta[] = [r(treasury), w(ANSEM_MINT), w(ansemAta), r(TOKEN_2022_PROGRAM)];
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: disc("burn_ansem") });
}

export type { Meta };
export { w as writable, r as readonly };
