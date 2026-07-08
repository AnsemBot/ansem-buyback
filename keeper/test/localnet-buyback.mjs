// End-to-end buyback-and-burn test against the localnet mainnet-fork.
// Prereq: ./scripts/localnet-fork.sh (shell 1) + ./scripts/localnet-deploy.sh (shell 2).
// Then: node keeper/test/localnet-buyback.mjs
//
// Proves: wrap_sol -> buyback_and_burn buys real (cloned) ANSEM via pump_amm CPI
// signed by the treasury PDA, then burns it, reducing ANSEM total supply. $0 risk.
import {
  Connection, Keypair, PublicKey, Transaction, SystemProgram,
  TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { OnlinePumpAmmSdk, PumpAmmSdk } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";
import { createHash } from "crypto";
import fs from "fs";

const DIR = process.env.LOCALNET_DIR ?? "./.localnet";
const conn = new Connection("http://127.0.0.1:8899", "confirmed");
const load = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p))));
const payer = load(`${DIR}/payer.json`);
const PROGRAM = load(`${DIR}/program-keypair.json`).publicKey;

const ANSEM = new PublicKey("9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const PUMP_AMM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const POOL = new PublicKey("FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC");

const disc = (n) => createHash("sha256").update("global:" + n).digest().subarray(0, 8);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const w = (p) => ({ pubkey: p, isSigner: false, isWritable: true });
const r = (p) => ({ pubkey: p, isSigner: false, isWritable: false });
const ataOf = (o, m, tp) => PublicKey.findProgramAddressSync([o.toBuffer(), tp.toBuffer(), m.toBuffer()], ATA)[0];
const amt = async (a) => { try { return (await conn.getTokenAccountBalance(a)).value.amount; } catch { return "0"; } };

const [treasury] = PublicKey.findProgramAddressSync([Buffer.from("treasury"), Buffer.from([254,50,177,1,0,0,0,64])], PROGRAM);
const tAnsem = ataOf(treasury, ANSEM, TOKEN2022);
const tWsol = ataOf(treasury, WSOL, TOKEN);
console.log("program:", PROGRAM.toBase58(), "\ntreasury:", treasury.toBase58());

const createAtaIx = (owner, mint, tp, addr) => new TransactionInstruction({
  programId: ATA, keys: [w(payer.publicKey), w(addr), r(owner), r(mint), r(SystemProgram.programId), r(tp)], data: Buffer.from([1]),
});
async function send(label, ixs) {
  try {
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [payer], { commitment: "confirmed" });
    console.log(`✅ ${label}`);
    return sig;
  } catch (e) { console.log(`❌ ${label}: ${e.message}`); if (e.logs) console.log(e.logs.join("\n")); throw e; }
}

await send("create treasury ATAs", [createAtaIx(treasury, WSOL, TOKEN, tWsol), createAtaIx(treasury, ANSEM, TOKEN2022, tAnsem)]);
// fund the treasury with native SOL (simulated fees); keep headroom for first-buy rent
await send("fund treasury 3 SOL", [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: treasury, lamports: 3_000_000_000 })]);
await send("wrap_sol (1.5)", [new TransactionInstruction({ programId: PROGRAM, keys: [w(treasury), w(tWsol), r(TOKEN), r(SystemProgram.programId)], data: Buffer.concat([disc("wrap_sol"), u64(1_500_000_000n)]) })]);

// assemble the pump_amm buy account list via the SDK, forward as remaining_accounts
const state = await new OnlinePumpAmmSdk(conn).swapSolanaState(POOL, treasury, tAnsem, tWsol);
const buy = (await new PumpAmmSdk().buyBaseInput(state, new BN(1_000_000), 5)).find((x) => x.programId.equals(PUMP_AMM));
const buyKeys = buy.keys.map((k) => ({ pubkey: k.pubkey, isSigner: false, isWritable: k.isWritable }));

const before = BigInt((await conn.getTokenSupply(ANSEM)).value.amount);
await send("buyback_and_burn", [
  ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
  new TransactionInstruction({ programId: PROGRAM, keys: [w(treasury), w(ANSEM), w(tAnsem), r(TOKEN2022), ...buyKeys], data: Buffer.concat([disc("buyback_and_burn"), u64(0n)]) }),
]);
const after = BigInt((await conn.getTokenSupply(ANSEM)).value.amount);

console.log(`\n🔥 ANSEM burned: ${(Number(before - after) / 1e6).toLocaleString()} (supply ${before} -> ${after})`);
console.log(`treasury ANSEM left: ${await amt(tAnsem)} (expect 0)`);
console.log(before > after && (await amt(tAnsem)) === "0" ? "\n✅ PASS: buyback-and-burn reduced ANSEM supply" : "\n⚠️ unexpected end state");
