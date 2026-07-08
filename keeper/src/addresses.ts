import { treasuryAccounts, PROGRAM_ID, ANSEM_MINT, ANSEM_PUMPSWAP_POOL } from "./config";

// Prints the addresses coin launchers need. The treasury PDA is the address
// to set as a coin's `creator` so its pump.fun fees route into the burner.
const t = treasuryAccounts();
console.log(JSON.stringify(
  {
    programId: PROGRAM_ID.toBase58(),
    treasuryPda_setThisAsCoinCreator: t.treasury.toBase58(),
    treasuryBump: t.bump,
    treasuryWsolAta: t.wsolAta.toBase58(),
    treasuryAnsemAta: t.ansemAta.toBase58(),
    ansemMint: ANSEM_MINT.toBase58(),
    ansemPumpswapPool: ANSEM_PUMPSWAP_POOL.toBase58(),
  },
  null,
  2
));
