import { Connection, PublicKey } from "@solana/web3.js";

// ---------------------------------------------------------------------------
// Cluster
// ---------------------------------------------------------------------------
export const RPC_URL =
  process.env.RPC_URL ??
  "https://mainnet.helius-rpc.com/?api-key=78574a48-8f0b-4e54-aff1-cd9e12d173e7";
export const connection = new Connection(RPC_URL, "confirmed");

// ---------------------------------------------------------------------------
// Our program (replace with your deployed vanity program id)
// ---------------------------------------------------------------------------
export const PROGRAM_ID = new PublicKey(
  process.env.PROGRAM_ID ?? "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS"
);

// ---------------------------------------------------------------------------
// Verified addresses (see programs/ansem_buyback/src/constants.rs)
// ---------------------------------------------------------------------------
export const ANSEM_MINT = new PublicKey("9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump");
export const ANSEM_PUMPSWAP_POOL = new PublicKey("FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC");

export const PUMP_PROGRAM = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const PUMP_AMM_PROGRAM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");

export const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");
export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM = new PublicKey("11111111111111111111111111111111");

// ---------------------------------------------------------------------------
// PDA derivations (seeds match constants.rs exactly)
// ---------------------------------------------------------------------------

/** Vanity nonce so the treasury PDA is `Ansem…` (matches constants.rs TREASURY_NONCE). */
export const TREASURY_NONCE = Buffer.from([254, 50, 177, 1, 0, 0, 0, 64]);

/** The treasury authority PDA — the 100% fee-share recipient, ATA owner, and
 * swap/burn signer. Vanity: `Ansem6KgSKByEizCYTz8TSwLaSmYSQ9R33cuU3YZHJiq`. */
export function treasuryPda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("treasury"), TREASURY_NONCE], PROGRAM_ID);
}

/** pump bonding-curve creator vault (hyphen seed). */
export function pumpCreatorVault(creator: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("creator-vault"), creator.toBuffer()],
    PUMP_PROGRAM
  );
}

/** pump_amm coin-creator vault authority (underscore seed). */
export function pumpAmmCreatorVaultAuthority(creator: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("creator_vault"), creator.toBuffer()],
    PUMP_AMM_PROGRAM
  );
}

export function eventAuthority(program: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], program);
}

/** Associated token address, tolerating an off-curve (PDA) owner. */
export function ata(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ATA_PROGRAM
  )[0];
}

// ---------------------------------------------------------------------------
// Convenience: the treasury's token accounts
// ---------------------------------------------------------------------------
export function treasuryAccounts() {
  const [treasury, bump] = treasuryPda();
  return {
    treasury,
    bump,
    wsolAta: ata(treasury, WSOL_MINT, TOKEN_PROGRAM),
    ansemAta: ata(treasury, ANSEM_MINT, TOKEN_2022_PROGRAM),
  };
}
