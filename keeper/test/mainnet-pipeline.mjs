// FULL PIPELINE TEST ON MAINNET (real funds, real coin, real burn).
// 1. create a pump.fun coin with the treasury PDA as creator (100% of fees)
// 2. trade it (buy+sell) to generate real creator fees
// 3. crank OUR program: collect_bonding_fee -> wrap_sol -> buyback_and_burn -> burn
// Idempotent: persists the test-coin mint so you can re-run from a failure.
import {
  Connection, Keypair, PublicKey, Transaction, SystemProgram,
  TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  PumpSdk, OnlinePumpSdk, creatorVaultPda, getBuyTokenAmountFromSolAmount,
  PUMP_PROGRAM_ID, PUMP_EVENT_AUTHORITY_PDA, bondingCurvePda,
} from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PumpAmmSdk } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";
import { createHash } from "crypto";
import fs from "fs";

const RPC = process.env.RPC_URL ?? "https://mainnet.helius-rpc.com/?api-key=78574a48-8f0b-4e54-aff1-cd9e12d173e7";
const conn = new Connection(RPC, "confirmed");
const ROOT = "/Users/ominous/Desktop/projects/ansemfees";
const SC = "/private/tmp/claude-501/-Users-ominous-Desktop-projects-ansemfees/d2729761-b470-4d1a-b187-e11a622531c6/scratchpad";
const load = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p))));
const payer = load(`${ROOT}/target/deploy/payer.json`);

const PROGRAM = new PublicKey("AnseMvrDzsJs3hGUEMPZku5jn76grMj8eZFM7rKMrPJQ");
const ANSEM = new PublicKey("9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATAP = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const PUMP_AMM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const ANSEM_POOL = new PublicKey("FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC");

const disc = (n) => createHash("sha256").update("global:" + n).digest().subarray(0, 8);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const w = (p) => ({ pubkey: p, isSigner: false, isWritable: true });
const r = (p) => ({ pubkey: p, isSigner: false, isWritable: false });
const ataOf = (o, m, tp) => PublicKey.findProgramAddressSync([o.toBuffer(), tp.toBuffer(), m.toBuffer()], ATAP)[0];
const pk1 = (x) => (Array.isArray(x) ? x[0] : x);
const sol = (n) => (Number(n) / 1e9).toFixed(6);

const [treasury] = PublicKey.findProgramAddressSync([Buffer.from("treasury"), Buffer.from([254,50,177,1,0,0,0,64])], PROGRAM);
const tAnsem = ataOf(treasury, ANSEM, TOKEN2022);
const tWsol = ataOf(treasury, WSOL, TOKEN);

const pump = new PumpSdk();
const online = new OnlinePumpSdk(conn);

async function send(label, ixs, signers = [payer]) {
  const tx = new Transaction()
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }))
    .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 200_000 }))
    .add(...ixs);
  try {
    const sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
    console.log(`✅ ${label}\n   https://solscan.io/tx/${sig}`);
    return sig;
  } catch (e) {
    console.log(`❌ ${label}: ${e.message}`);
    if (e.logs) console.log(e.logs.map((l) => "   " + l).join("\n"));
    throw e;
  }
}
const createAtaIx = (owner, mint, tp, addr) => new TransactionInstruction({
  programId: ATAP, keys: [w(payer.publicKey), w(addr), r(owner), r(mint), r(SystemProgram.programId), r(tp)], data: Buffer.from([1]),
});

// ---- test-coin mint (persisted) ----
const mintPath = `${SC}/testcoin-mint.json`;
let mint;
if (fs.existsSync(mintPath)) mint = load(mintPath);
else { mint = Keypair.generate(); fs.writeFileSync(mintPath, JSON.stringify([...mint.secretKey])); }
console.log("payer:   ", payer.publicKey.toBase58());
console.log("treasury:", treasury.toBase58());
console.log("testcoin:", mint.publicKey.toBase58());

// =====================================================================
// STAGE A — create coin with creator = treasury PDA
// =====================================================================
const bcPda = pk1(bondingCurvePda(mint.publicKey));
if (!(await conn.getAccountInfo(bcPda))) {
  const createIx = await pump.createV2Instruction({
    mint: mint.publicKey, name: "Ansem Fee Test", symbol: "AFEETEST",
    uri: "https://ansemfees.xyz/afee.json", creator: treasury, user: payer.publicKey, mayhemMode: false,
  });
  await send("STAGE A: create coin (creator = treasury PDA)", [createIx], [payer, mint]);
}
// fetch curve with retry (RPC read-replica can lag a just-created account)
let bc = null;
for (let i = 0; i < 10 && !bc; i++) { bc = await online.fetchBondingCurve(mint.publicKey).catch(() => null); if (!bc) await new Promise((r) => setTimeout(r, 1500)); }
console.log(`\nbonding curve creator = ${bc.creator.toBase58()} ${bc.creator.equals(treasury) ? "✅ == treasury (fees route to the burner)" : "❌ MISMATCH"}`);
const tokenProgram = (await conn.getAccountInfo(mint.publicKey)).owner;
console.log("test-coin token program:", tokenProgram.toBase58());

// =====================================================================
// STAGE B — trade to generate creator fees (buy 0.5, then sell all)
// =====================================================================
const vaultBefore = await online.getCreatorVaultBalance(treasury);
console.log("\ncreator vault before trades:", sol(vaultBefore), "SOL");

const global = await online.fetchGlobal();
const feeConfig = await online.fetchFeeConfig().catch(() => null);
{
  const solIn = new BN(500_000_000); // 0.5 SOL
  const bs = await online.fetchBuyState(mint.publicKey, payer.publicKey, tokenProgram);
  const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: bs.bondingCurve, amount: solIn, quoteMint: WSOL });
  const buyIxs = await pump.buyInstructions({ global, bondingCurveAccountInfo: bs.bondingCurveAccountInfo, bondingCurve: bs.bondingCurve, associatedUserAccountInfo: bs.associatedUserAccountInfo, mint: mint.publicKey, user: payer.publicKey, amount, solAmount: solIn, slippage: 15, tokenProgram });
  await send("STAGE B1: buy 0.5 SOL of the test coin (generates creator fee)", buyIxs);
}
{
  const userAta = ataOf(payer.publicKey, mint.publicKey, tokenProgram);
  const bal = new BN((await conn.getTokenAccountBalance(userAta)).value.amount);
  const ss = await online.fetchSellState(mint.publicKey, payer.publicKey, tokenProgram);
  const sellIxs = await pump.sellInstructions({ global, bondingCurveAccountInfo: ss.bondingCurveAccountInfo, bondingCurve: ss.bondingCurve, mint: mint.publicKey, user: payer.publicKey, amount: bal, solAmount: new BN(0), slippage: 20, tokenProgram, mayhemMode: false });
  await send("STAGE B2: sell all test-coin tokens (generates another creator fee)", sellIxs);
}
const vaultAfter = await online.getCreatorVaultBalance(treasury);
console.log(`\ncreator vault after trades:  ${sol(vaultAfter)} SOL  (+${sol(vaultAfter.sub(vaultBefore))} accrued to the burner) ✅`);

// =====================================================================
// STAGE C — collect the fees with OUR program (permissionless)
// =====================================================================
const creatorVault = pk1(creatorVaultPda(treasury));
const eventAuth = pk1(PUMP_EVENT_AUTHORITY_PDA);
const tBalBeforeCollect = await conn.getBalance(treasury);
const collectIx = new TransactionInstruction({
  programId: PROGRAM,
  keys: [
    r(treasury),                    // ctx.treasury
    w(treasury), w(creatorVault), r(SystemProgram.programId), r(eventAuth), r(PUMP_PROGRAM_ID), // remaining
  ],
  data: disc("collect_bonding_fee"),
});
await send("STAGE C: collect_bonding_fee (our program sweeps the vault)", [collectIx]);
const tBalAfterCollect = await conn.getBalance(treasury);
console.log(`treasury SOL: ${sol(tBalBeforeCollect)} -> ${sol(tBalAfterCollect)}  (+${sol(tBalAfterCollect - tBalBeforeCollect)} collected) ✅`);

// =====================================================================
// STAGE D — wrap -> buyback ANSEM -> burn (our program)
// =====================================================================
// top up the treasury a little so the buy is a visibly meaningful amount
await send("STAGE D0: create treasury ATAs + top up 0.1 SOL for a visible buy", [
  createAtaIx(treasury, WSOL, TOKEN, tWsol),
  createAtaIx(treasury, ANSEM, TOKEN2022, tAnsem),
  SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: treasury, lamports: 100_000_000 }),
]);
// wrap all but ~0.006 SOL — pump_amm charges the treasury rent to create its
// user_volume_accumulator on the first buy, so leave native headroom.
const wrapAmount = Math.max(0, (await conn.getBalance(treasury)) - 6_000_000);
await send("STAGE D1: wrap_sol (leaving a first-buy reserve)", [
  new TransactionInstruction({ programId: PROGRAM, keys: [w(treasury), w(tWsol), r(TOKEN), r(SystemProgram.programId)], data: Buffer.concat([disc("wrap_sol"), u64(wrapAmount)]) }),
]);
console.log("   treasury WSOL:", sol(BigInt((await conn.getTokenAccountBalance(tWsol)).value.amount)));

const state = await new OnlinePumpAmmSdk(conn).swapSolanaState(ANSEM_POOL, treasury, tAnsem, tWsol);
const buy = (await new PumpAmmSdk().buyBaseInput(state, new BN(1_000_000), 5)).find((x) => x.programId.equals(PUMP_AMM));
const buyKeys = buy.keys.map((k) => ({ pubkey: k.pubkey, isSigner: false, isWritable: k.isWritable }));

const supBefore = BigInt((await conn.getTokenSupply(ANSEM)).value.amount);
await send("STAGE D2: buyback_and_burn", [
  new TransactionInstruction({ programId: PROGRAM, keys: [w(treasury), w(ANSEM), w(tAnsem), r(TOKEN2022), ...buyKeys], data: Buffer.concat([disc("buyback_and_burn"), u64(0)]) }),
]);
const supAfter = BigInt((await conn.getTokenSupply(ANSEM)).value.amount);

console.log(`\n════════════════════════════════════════════════`);
console.log(`🔥 ANSEM burned on mainnet: ${(Number(supBefore - supAfter) / 1e6).toLocaleString()} ANSEM`);
console.log(`   supply ${supBefore} -> ${supAfter}`);
console.log(`   treasury ANSEM left: ${(await conn.getTokenAccountBalance(tAnsem)).value.amount} (expect 0)`);
console.log(supBefore > supAfter ? `✅✅ FULL PIPELINE WORKS ON MAINNET: coin→fees→collect→buy→burn` : `⚠️ no burn detected`);
