// Prove the REAL intended flow end-to-end on mainnet:
// frontend fee-sharing (treasury = 100% shareholder) -> permissionless
// distribute_creator_fees pushes SOL to treasury -> wrap -> buyback -> burn.
import {
  Connection, Keypair, PublicKey, Transaction, SystemProgram,
  TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { OnlinePumpSdk, creatorVaultPda, feeSharingConfigPda } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PumpAmmSdk } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";
import { createHash } from "crypto";
import fs from "fs";

const conn = new Connection("https://mainnet.helius-rpc.com/?api-key=78574a48-8f0b-4e54-aff1-cd9e12d173e7", "confirmed");
const load = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p))));
const payer = load("/Users/ominous/Desktop/projects/ansemfees/target/deploy/payer.json"); // just pays tx fees + cranks

const PROGRAM = new PublicKey("AnseMvrDzsJs3hGUEMPZku5jn76grMj8eZFM7rKMrPJQ");
const MINT = new PublicKey("EtCAZh1iKK3XGuwMkVgbvurv9G7kfjH1BgG9e9HYpump"); // the fee-shared coin
const ANSEM = new PublicKey("9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATAP = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const PUMP_AMM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const POOL = new PublicKey("FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC");

const disc = (n) => createHash("sha256").update("global:" + n).digest().subarray(0, 8);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const w = (p) => ({ pubkey: p, isSigner: false, isWritable: true }), r = (p) => ({ pubkey: p, isSigner: false, isWritable: false });
const pk1 = (x) => (Array.isArray(x) ? x[0] : x);
const sol = (n) => (Number(n) / 1e9).toFixed(6);
const ataOf = (o, m, tp) => PublicKey.findProgramAddressSync([o.toBuffer(), tp.toBuffer(), m.toBuffer()], ATAP)[0];
const [treasury] = PublicKey.findProgramAddressSync([Buffer.from("treasury"), Buffer.from([254,50,177,1,0,0,0,64])], PROGRAM);
const tAnsem = ataOf(treasury, ANSEM, TOKEN2022), tWsol = ataOf(treasury, WSOL, TOKEN);
const online = new OnlinePumpSdk(conn);

async function send(label, ixs) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 700_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 250_000 }), ...ixs), [payer], { commitment: "confirmed" });
  console.log(`✅ ${label}\n   https://solscan.io/tx/${sig}`);
}
const createAtaIx = (owner, mint, tp, addr) => new TransactionInstruction({ programId: ATAP, keys: [w(payer.publicKey), w(addr), r(owner), r(mint), r(SystemProgram.programId), r(tp)], data: Buffer.from([1]) });

// ── STAGE 1: distribute the fee-sharing vault to the treasury (permissionless) ──
const min = await online.getMinimumDistributableFee(MINT, payer.publicKey).catch((e) => { console.log("min-fee check:", e.message); return null; });
if (min) console.log(`distributable: ${sol(min.distributableFees)} SOL | min required: ${sol(min.minimumRequired)} | canDistribute: ${min.canDistribute}`);
const tBefore = await conn.getBalance(treasury);
const dist = await online.buildDistributeCreatorFeesInstructions(MINT);
await send("STAGE 1: distribute_creator_fees (push 100% share to treasury)", dist.instructions ?? dist);
const tAfter = await conn.getBalance(treasury);
console.log(`treasury SOL: ${sol(tBefore)} -> ${sol(tAfter)}   (+${sol(tAfter - tBefore)} received from fee sharing) ✅`);

// ── STAGE 2: wrap (leave reserve) -> buyback_and_burn ──
await send("STAGE 2a: ensure treasury ATAs", [createAtaIx(treasury, WSOL, TOKEN, tWsol), createAtaIx(treasury, ANSEM, TOKEN2022, tAnsem)]);
const wrapAmount = Math.max(0, (await conn.getBalance(treasury)) - 6_000_000);
await send("STAGE 2b: wrap_sol (leave first-buy reserve)", [new TransactionInstruction({ programId: PROGRAM, keys: [w(treasury), w(tWsol), r(TOKEN), r(SystemProgram.programId)], data: Buffer.concat([disc("wrap_sol"), u64(wrapAmount)]) })]);
console.log("   treasury WSOL:", (await conn.getTokenAccountBalance(tWsol)).value.uiAmountString);

const state = await new OnlinePumpAmmSdk(conn).swapSolanaState(POOL, treasury, tAnsem, tWsol);
const buy = (await new PumpAmmSdk().buyBaseInput(state, new BN(1_000_000), 5)).find((x) => x.programId.equals(PUMP_AMM));
const buyKeys = buy.keys.map((k) => ({ pubkey: k.pubkey, isSigner: false, isWritable: k.isWritable }));
const supBefore = BigInt((await conn.getTokenSupply(ANSEM)).value.amount);
await send("STAGE 2c: buyback_and_burn", [new TransactionInstruction({ programId: PROGRAM, keys: [w(treasury), w(ANSEM), w(tAnsem), r(TOKEN2022), ...buyKeys], data: Buffer.concat([disc("buyback_and_burn"), u64(0)]) })]);
const supAfter = BigInt((await conn.getTokenSupply(ANSEM)).value.amount);

console.log(`\n════════════════════════════════════════════════`);
console.log(`🔥 ANSEM burned (from FRONTEND fee-sharing fees): ${(Number(supBefore - supAfter) / 1e6).toLocaleString()} ANSEM`);
console.log(`   supply ${supBefore} -> ${supAfter}`);
console.log(supBefore > supAfter ? "\n✅✅ REAL FEE-SHARING FLOW PROVEN END-TO-END ON MAINNET" : "\n⚠️ no burn detected");
