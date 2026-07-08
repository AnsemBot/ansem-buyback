# Security Policy

`ansem_buyback` is a trustless, permissionless buyback-and-burn program deployed
at `AnseMvrDzsJs3hGUEMPZku5jn76grMj8eZFM7rKMrPJQ` on Solana mainnet.

## Reporting a vulnerability

Please report privately via a
[GitHub security advisory](https://github.com/AnsemBot/ansem-buyback/security/advisories/new).
If that is unavailable, open an issue **without exploit details** and request a
private channel.

## Design & trust properties

- **No custody, no admin, no keeper authority.** Every instruction is
  permissionless. There is no withdraw instruction; the only way value leaves the
  treasury PDA is swap-into-$ANSEM-then-burn.
- Fee recipient (treasury PDA): `Ansem6KgSKByEizCYTz8TSwLaSmYSQ9R33cuU3YZHJiq`.

## Known limitations (disclosed for transparency)

This program has **not** had a professional third-party audit — only an automated
adversarial review. Known, accepted residual risks:

1. **MEV / sandwich leak.** The on-chain min-out is derived from the pool's own
   same-tx reserves, so it does not prevent a same-block sandwich. Bounded per
   crank by `MAX_CLIP_LAMPORTS` (5 SOL) and the terminal burn (no principal
   theft — a sandwich only skims execution quality, never drains funds).
2. **External-dependency / immutability fragility.** The buyback CPIs a fixed
   PumpSwap pool with a fixed instruction layout. If pump.fun changes that layout
   and the program is immutable, the buyback path could revert and any fees
   in-transit in the treasury at that time would be stranded, with no recovery.
   This is inherent to a trustless program that is both immutable and depends on
   an external (upgradeable) protocol.
3. **Live fee assumption.** `ASSUMED_POOL_FEE_BPS` (2%) plus `MAX_BUY_SLIPPAGE_BPS`
   (3%) give ~5% headroom over the live pool fee; a sustained pump fee above that
   would revert cranks until it drops.

None of the above allow theft of principal; the terminal action is always a burn.
