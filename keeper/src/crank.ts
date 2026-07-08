import fs from "fs";
import os from "os";
import {
  Keypair,
  PublicKey,
  Transaction,
  ComputeBudgetProgram,
  sendAndConfirmTransaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { OnlinePumpSdk } from "@pump-fun/pump-sdk";
import {
  connection,
  treasuryAccounts,
  ANSEM_MINT,
  WSOL_MINT,
  TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
  ATA_PROGRAM,
} from "./config";
import { wrapSolIx, buybackAndBurnIx, burnAnsemIx } from "./ix";
import { buildBuyAccounts } from "./pumpswap";

// Fully permissionless crank: anyone can run this. It only pays tx fees; every
// instruction it sends could be sent by any other wallet with the same effect.
//
// FLOW (matches the pump.fun frontend "share creator fees" UX): coins that set
// the treasury PDA as a 100% fee-share shareholder accrue fees to a per-coin
// sharing-config vault. This crank calls pump's permissionless
// `distribute_creator_fees` to push the treasury's share (native SOL) to the
// treasury, then converts it: wrap -> buyback $ANSEM -> burn.
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 60_000);
const PRIORITY_FEE = Number(process.env.PRIORITY_FEE_MICROLAMPORTS ?? 50_000);
// pump_amm charges the treasury rent to create its user_volume_accumulator on
// its first buy; leaving ~0.006 SOL native avoids an "insufficient lamports" revert.
const WRAP_RESERVE_LAMPORTS = 6_000_000;

function loadPayer(): Keypair {
  const path = process.env.KEEPER_KEYPAIR ?? `${os.homedir()}/.config/solana/id.json`;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, "utf8"))));
}
const payer = loadPayer();
const pump = new OnlinePumpSdk(connection);

// The mints whose fees route to the treasury (treasury set as 100% shareholder).
// v0: supplied explicitly. Productionize by discovering them from pump_fees
// SharingConfig accounts whose shareholders include the treasury PDA.
function feeSourceMints(): PublicKey[] {
  const raw = process.env.FEE_SOURCE_MINTS ?? "";
  return raw.split(",").map((s) => s.trim()).filter(Boolean).map((s) => new PublicKey(s));
}

function createAtaIdempotentIx(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey, ataAddr: PublicKey) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: ataAddr, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: new PublicKey("11111111111111111111111111111111"), isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  });
}

async function send(label: string, ixs: TransactionInstruction[]): Promise<string | null> {
  try {
    const tx = new Transaction()
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 700_000 }))
      .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_FEE }))
      .add(...ixs);
    const sig = await sendAndConfirmTransaction(connection, tx, [payer], { commitment: "confirmed" });
    console.log(`✅ ${label}: ${sig}`);
    return sig;
  } catch (e: any) {
    console.log(`⏭️  ${label}: ${e.message?.split("\n")[0] ?? e}`);
    return null;
  }
}

async function ensureAtas() {
  const { treasury, wsolAta, ansemAta } = treasuryAccounts();
  await send("ensure treasury ATAs", [
    createAtaIdempotentIx(treasury, WSOL_MINT, TOKEN_PROGRAM, wsolAta),
    createAtaIdempotentIx(treasury, ANSEM_MINT, TOKEN_2022_PROGRAM, ansemAta),
  ]);
}

async function tick() {
  const { treasury } = treasuryAccounts();
  console.log(`\n— crank @ ${new Date().toISOString()} — payer ${payer.publicKey.toBase58()}`);

  // 1. push each fee-shared coin's treasury share (native SOL) into the treasury
  for (const mint of feeSourceMints()) {
    try {
      const min = await pump.getMinimumDistributableFee(mint, payer.publicKey);
      if (!min.canDistribute) continue;
      const dist: any = await pump.buildDistributeCreatorFeesInstructions(mint);
      await send(`distribute ${mint.toBase58().slice(0, 6)}…`, dist.instructions ?? dist);
    } catch (e: any) {
      console.log(`⏭️  distribute ${mint.toBase58().slice(0, 6)}…: ${e.message?.split("\n")[0] ?? e}`);
    }
  }

  // 2. convert whatever native SOL is in the treasury: wrap -> buyback -> burn
  const lamports = await connection.getBalance(treasury);
  const wrapAmount = Math.max(0, lamports - WRAP_RESERVE_LAMPORTS);
  if (wrapAmount > 0) await send("wrap SOL -> WSOL", [wrapSolIx(BigInt(wrapAmount))]);

  const buyAccounts = await buildBuyAccounts();
  await send("buyback & burn ANSEM", [buybackAndBurnIx(buyAccounts, 0n)]);
  await send("burn any donated ANSEM", [burnAnsemIx()]);
}

async function main() {
  console.log(`treasury: ${treasuryAccounts().treasury.toBase58()}`);
  console.log(`fee-source coins: ${feeSourceMints().map((m) => m.toBase58()).join(", ") || "(none set — export FEE_SOURCE_MINTS)"}`);
  await ensureAtas();
  await tick();
  if (process.env.ONCE === "1") return;
  setInterval(() => tick().catch((e) => console.error(e)), INTERVAL_MS);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
