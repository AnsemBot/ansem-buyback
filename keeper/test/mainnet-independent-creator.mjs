// Prove fee routing is independent of the deploy wallet: create a coin from a
// FRESH wallet W (unrelated to the program owner / payer 42bf), with creator =
// treasury PDA, and show fees accrue to the TREASURY vault, not W's vault.
import {
  Connection, Keypair, PublicKey, Transaction, SystemProgram,
  TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { PumpSdk, OnlinePumpSdk, getBuyTokenAmountFromSolAmount, bondingCurvePda, creatorVaultPda } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import fs from "fs";

const RPC = "https://mainnet.helius-rpc.com/?api-key=78574a48-8f0b-4e54-aff1-cd9e12d173e7";
const conn = new Connection(RPC, "confirmed");
const ROOT = "/Users/ominous/Desktop/projects/ansemfees";
const SC = "/private/tmp/claude-501/-Users-ominous-Desktop-projects-ansemfees/d2729761-b470-4d1a-b187-e11a622531c6/scratchpad";
const load = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p))));
const funder = load(`${ROOT}/target/deploy/payer.json`); // 42bf, funds the fresh wallet only
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const treasury = new PublicKey("4ep3unCUFsAM27xRtbnJmCcdXEP1urdKPg9VPKcKcLXz");

const pk1 = (x) => (Array.isArray(x) ? x[0] : x);
const sol = (n) => (Number(n) / 1e9).toFixed(6);
const pump = new PumpSdk();
const online = new OnlinePumpSdk(conn);

// fresh, unrelated deployer wallet W (persisted)
const wPath = `${SC}/fresh-deployer.json`;
let W = fs.existsSync(wPath) ? load(wPath) : Keypair.generate();
if (!fs.existsSync(wPath)) fs.writeFileSync(wPath, JSON.stringify([...W.secretKey]));
// fresh mint (persisted)
const mPath = `${SC}/testcoin2-mint.json`;
let mint = fs.existsSync(mPath) ? load(mPath) : Keypair.generate();
if (!fs.existsSync(mPath)) fs.writeFileSync(mPath, JSON.stringify([...mint.secretKey]));

console.log("fresh deployer W:", W.publicKey.toBase58(), "(NOT the program owner, NOT 42bf)");
console.log("payer/funder    :", funder.publicKey.toBase58(), "(program upgrade authority)");
console.log("treasury PDA    :", treasury.toBase58());
console.log("test coin #2    :", mint.publicKey.toBase58());

async function send(label, ixs, signers) {
  const sig = await sendAndConfirmTransaction(conn,
    new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 200_000 }), ...ixs),
    signers, { commitment: "confirmed" });
  console.log(`✅ ${label}\n   https://solscan.io/tx/${sig}`);
}

// fund W with 0.5 SOL (only funding — W acts entirely on its own from here)
if ((await conn.getBalance(W.publicKey)) < 0.4e9) {
  await send("fund fresh wallet W with 0.5 SOL", [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: W.publicKey, lamports: 500_000_000 })], [funder]);
}

// STAGE A: W creates the coin, creator = treasury PDA
if (!(await conn.getAccountInfo(pk1(bondingCurvePda(mint.publicKey))))) {
  const createIx = await pump.createV2Instruction({ mint: mint.publicKey, name: "Ansem Fee Test 2", symbol: "AFEE2", uri: "https://ansemfees.xyz/afee2.json", creator: treasury, user: W.publicKey, mayhemMode: false });
  await send("STAGE A: W creates coin (creator = treasury PDA)", [createIx], [W, mint]);
}
let bc = null;
for (let i = 0; i < 10 && !bc; i++) { bc = await online.fetchBondingCurve(mint.publicKey).catch(() => null); if (!bc) await new Promise((r) => setTimeout(r, 1500)); }
const tokenProgram = (await conn.getAccountInfo(mint.publicKey)).owner;
console.log(`\nbondingCurve.creator = ${bc.creator.toBase58()}`);
console.log(`  == treasury?  ${bc.creator.equals(treasury) ? "✅ YES" : "❌"}    == W (deployer)? ${bc.creator.equals(W.publicKey) ? "❌ YES" : "no ✅"}`);

// STAGE B: W trades (buy+sell cycles) to generate measurable creator fees
const treasVault = pk1(creatorVaultPda(treasury));
const wVault = pk1(creatorVaultPda(W.publicKey));
const rawVault = async (v) => (await conn.getAccountInfo(v))?.lamports ?? 0;
const tBefore = await rawVault(treasVault), wBefore = await rawVault(wVault);
console.log(`\ntreasury vault raw lamports before: ${sol(tBefore)} SOL   (${treasVault.toBase58()})`);

const global = await online.fetchGlobal();
const feeConfig = await online.fetchFeeConfig().catch(() => null);
const userAta = PublicKey.findProgramAddressSync([W.publicKey.toBuffer(), tokenProgram.toBuffer(), mint.publicKey.toBuffer()], new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))[0];
for (let cycle = 1; cycle <= 3; cycle++) {
  const solIn = new BN(200_000_000);
  const bs = await online.fetchBuyState(mint.publicKey, W.publicKey, tokenProgram);
  const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: bs.bondingCurve, amount: solIn, quoteMint: WSOL });
  await send(`STAGE B${cycle}a: W buys 0.2 SOL`, await pump.buyInstructions({ global, bondingCurveAccountInfo: bs.bondingCurveAccountInfo, bondingCurve: bs.bondingCurve, associatedUserAccountInfo: bs.associatedUserAccountInfo, mint: mint.publicKey, user: W.publicKey, amount, solAmount: solIn, slippage: 20, tokenProgram }), [W]);
  const bal = new BN((await conn.getTokenAccountBalance(userAta)).value.amount);
  const ss = await online.fetchSellState(mint.publicKey, W.publicKey, tokenProgram);
  await send(`STAGE B${cycle}b: W sells all`, await pump.sellInstructions({ global, bondingCurveAccountInfo: ss.bondingCurveAccountInfo, bondingCurve: ss.bondingCurve, mint: mint.publicKey, user: W.publicKey, amount: bal, solAmount: new BN(0), slippage: 25, tokenProgram, mayhemMode: false }), [W]);
}
const tAfter = await rawVault(treasVault), wAfter = await rawVault(wVault);

console.log(`\n──────── FEE ROUTING (the whole point) ────────`);
console.log(`treasury vault: ${sol(tBefore)} -> ${sol(tAfter)}   (+${sol(tAfter - tBefore)})  ${tAfter > tBefore ? "✅ fees accrued to the TREASURY" : "❌"}`);
console.log(`W (deployer)  : ${sol(wBefore)} -> ${sol(wAfter)}   (+${sol(wAfter - wBefore)})  ${wAfter === wBefore ? "✅ deployer vault got NOTHING" : "❌ deployer got fees!"}`);
console.log(tAfter > tBefore && wAfter === wBefore ? "\n✅✅ CONFIRMED: a fresh deployer's coin routes 100% of creator fees to the treasury PDA, not the deployer" : "\n⚠️ unexpected — investigate");
