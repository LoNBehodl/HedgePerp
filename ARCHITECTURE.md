# PerpFun — Oracle-Free Perp Funding-Rate Prediction Markets on Solana

**Target:** Solana Foundation *"Perps and Prediction Markets"* Hackathon (Deadline: **Dec 8, 2026, 4:00 PM ET** · $50,000 Main Track across top 6 + $1,000 PREDICT pm-AMM Spark bounty + OrbitFlare Free Developer RPC).

---

## 1. Core Thesis (One-Liner)
**PerpFun** is the first **oracle-free, self-settling prediction market** on Solana: traders bet on or hedge 24h perpetual funding rates by settling **directly against `percolator-lean`'s live on-chain cumulative funding index** — with **zero oracle committee, zero admin keys, 1:1 complete-set collateralization, a verify-only Paradigm pm-AMM, and machine-checked Lean 4 solvency proofs**.

---

## 2. Verified On-Chain Settlement Source (`percolator-lean`)
Source: `aeyakovenko/percolator-cli` (`src/lean/constants.ts`, `src/lean/parsers.ts`, pinned to mainnet `9431d62` / `2dc4d21`).

- **Program ID (Mainnet):** `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB`
- **Live Mainnet Markets:**
  - **BTC/USD (id 1):** `4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp`
  - **ETH/USD (id 6):** `74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tE...` *(verify full pubkey from `percolator-cli/lean-mainnet-r4.json`)*
  - **Built-in funding:** `+0.01%/8h` base, `±0.05%` deadband, `±1%/8h` cap (`SLOTS_PER_8H = 72_000`).
- **Exact `Market` Account Byte Offsets (`MktOff`):**
  - `0..4`: `magic` (`u32`, must equal `MAGIC.MARKET`)
  - `4..6`: `status` (`u16`)
  - `8..16`: `marketId` (`u64`)
  - `112..120`: `markPrice` (`u64`)
  - `120..128`: `lastOracleSlot` (`u64`) — staleness check before settlement
  - `304..312`: `kLong` (`u64`) — cumulative long funding index (biased by `K_ZERO`)
  - `312..320`: `kShort` (`u64`) — cumulative short funding index (biased by `K_ZERO`)
  - `400..408`: `fundingCfg` (`u64`)
  - `408..416`: `premiumEwma` (`u64`, `2^62`-biased signed E6)

**Zero external IDL crates required:** Our Anchor program validates `perp_market.owner == PERCOLATOR_PROGRAM_ID`, `data.len() == MARKET_SIZE`, `data[0..4] == MAGIC_MARKET`, and reads `kLong`, `markPrice`, and `lastOracleSlot` directly by byte offset.

---

## 3. On-Chain Program (Anchor 1.2.1 — 6 Instructions)
1. **`create_market(perp_market, duration_slots, threshold_k_delta)`**
   - Snapshots `(start_k_long, start_mark_price, start_slot, end_slot, threshold_k_delta)` directly from `percolator-lean`.
   - Initializes 1:1 USDC collateral vault PDA, YES/NO SPL mints, and pm-AMM pool state (`L`, reserves `x`, `y`).
2. **`mint_complete_set(amount)`**
   - Transfers `amount` USDC into vault PDA → mints `amount` YES + `amount` NO.
3. **`redeem_complete_set(amount)`**
   - Burns `amount` YES + `amount` NO → transfers `amount` USDC back to user.
4. **`swap_pm_amm(side, amount_in, min_amount_out, new_x, new_y)`**
   - **Verify-only Paradigm pm-AMM** (Gaussian invariant `(y - x)·Φ((y - x)/L) + L·φ((y - x)/L) - y = 0` with fixed-point LUT + rounding strictly in pool's favor).
   - Client solves trade off-chain; Anchor program verifies invariant + balance conservation in minimal CU.
   - *(Optional Day 3 check: inspect `EwanSpark/pmAMM` devnet `EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV` to see if CPI integration also qualifies for the $1,000 Spark bounty.)*
5. **`settle(perp_market)`**
   - **100% permissionless** once `clock.slot >= end_slot && lastOracleSlot >= end_slot`.
   - Computes signed `delta_k = (end_k_long as i128) - (start_k_long as i128)`.
   - Sets `outcome = if delta_k >= threshold_k_delta { Outcome::Yes } else { Outcome::No }`.
6. **`claim_winnings(amount)`**
   - Burns `amount` winning outcome tokens → pays `amount` USDC from vault PDA.

---

## 4. Formal Verification & Testing Stack (WSL 2 `Ubuntu-24.04`)
Verified local toolchain: `rustc 1.99.1`, `solana 4.3.2`, `anchor 1.2.1`, `lean 4.36.0`, `lake 5.0.0`.
*(16 GB RAM guardrail: run `lake build` and `cargo build-sbf` sequentially, never in parallel.)*

- **Lean 4 (`lean/PerpFunSolvency.lean`, 0 `sorry`s):**
  1. **Collateral Solvency:** `vault_usdc >= max(yes_supply, no_supply)` holds inductively across ALL sequences of `mint_complete_set`, `redeem_complete_set`, `swap_pm_amm`, `settle`, `claim_winnings`.
  2. **Pool Rounding Safety:** Verify-only pm-AMM rounding never leaks value to traders.
  3. **Overflow-Free Settlement:** `delta_k : Int` / `i128` never overflows or wraps across all `u64` `kLong` values.
- **LiteSVM Mainnet-Clone Test (`0.35s`):**
  - Fetch & clone the live mainnet `percolator-lean` BTC/USD account (`4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp`) into LiteSVM to prove end-to-end oracle-free settlement against real on-chain funding data.

---

## 5. Single-Page Frontend + OrbitFlare RPC
- Live `percolator-lean` BTC/USD & ETH/USD funding rate chart + implied YES/NO probability.
- **One-Click Funding Hedge Calculator:** enter perp position size → computes exact YES hedge size → single-tx buy.
- **Lean 4 Verified** badge + live **Permissionless Settle** button.

---

## 6. 6-Day Sprint Schedule
- **Day 1 (Dec 2):** Init Anchor workspace + fetch exact `MARKET_SIZE`/`MAGIC.MARKET`/`K_ZERO` from `percolator-cli` + implement all 6 instructions.
- **Day 2 (Dec 3):** LiteSVM full test suite including mainnet `percolator-lean` account clone test.
- **Day 3 (Dec 4):** `lean/PerpFunSolvency.lean` machine-checked proofs (`lake build`, 0 `sorry`s) + check `$PREDICT` pm-AMM bounty compatibility.
- **Day 4 (Dec 5):** Single-page Next.js/Vite frontend + wallet adapter + OrbitFlare RPC.
- **Day 5 (Dec 6):** Devnet deploy + seed live markets + end-to-end QA.
- **Day 6 (Dec 7):** 3-minute demo video + GitHub polish + submit (deadline Dec 8, 4:00 PM ET).
