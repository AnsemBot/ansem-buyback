import { PublicKey } from "@solana/web3.js";
import type { Meta } from "./ix";
import {
  connection,
  treasuryAccounts,
  ANSEM_MINT,
  ANSEM_PUMPSWAP_POOL,
  WSOL_MINT,
} from "./config";

/**
 * Assemble the pump_amm `buy` account list (IDL order) that our program's
 * `buyback_and_burn` forwards. `user` is the treasury PDA.
 *
 * ⚠️ INTEGRATION POINT. The buy account list includes pump-internal PDAs
 * (global_config, protocol_fee_recipient + its ATA, fee_config, volume
 * accumulators) whose derivation is owned by the official SDK. Rather than
 * re-derive them by hand (fragile across pump upgrades), build the instruction
 * with `@pump-fun/pump-swap-sdk` and return its `.keys`.
 *
 * Pin the SDK version and confirm the method name against the installed
 * package before mainnet — this adapter targets the common surface but is the
 * one spot the research flagged as SDK-owned.
 */
export async function buildBuyAccounts(): Promise<Meta[]> {
  const { treasury } = treasuryAccounts();

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  let sdk: any;
  try {
    sdk = require("@pump-fun/pump-swap-sdk");
  } catch {
    throw new Error(
      "install @pump-fun/pump-swap-sdk and wire buildBuyAccounts() — see keeper/src/pumpswap.ts"
    );
  }

  // Typical surface (confirm against your installed version):
  //   const amm = new sdk.PumpAmmSdk(connection);
  //   const ix = await amm.buyBaseInstruction({ pool, user, baseMint, quoteMint, ... });
  // We only need the *account metas*; args are set by our on-chain program.
  const PumpAmmSdk = sdk.PumpAmmSdk ?? sdk.PumpAmmInternalSdk ?? sdk.default;
  if (!PumpAmmSdk) throw new Error("unexpected pump-swap-sdk shape — inspect exports");
  const amm = new PumpAmmSdk(connection);

  // Ask the SDK for a buy instruction with our treasury PDA as the user. The
  // amounts are placeholders — our program overwrites them with reserve-bounded
  // values on-chain — we consume only the resolved account list.
  const built = await amm.buyBaseInput?.(
    ANSEM_PUMPSWAP_POOL,
    treasury, // user
    1n, // placeholder base out
    1n // placeholder max quote in
  );
  const ix = built?.instructions?.at(-1) ?? built;
  if (!ix?.keys) throw new Error("SDK did not return a buy instruction with keys");

  // sanity: pool + mints must match what our program hard-checks
  const keys: Meta[] = ix.keys.map((k: any) => ({
    pubkey: new PublicKey(k.pubkey),
    isSigner: false, // program forces the treasury signer via invoke_signed
    isWritable: !!k.isWritable,
  }));
  const has = (p: PublicKey) => keys.some((k) => k.pubkey.equals(p));
  if (!has(ANSEM_PUMPSWAP_POOL) || !has(ANSEM_MINT) || !has(WSOL_MINT)) {
    throw new Error("assembled buy accounts missing pool/ANSEM/WSOL — check SDK version");
  }
  return keys;
}
