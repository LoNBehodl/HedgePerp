# Codex Autonomous Build Prompt — PerpFun (Solana Perps & Prediction Markets Hackathon)

Copy and paste everything below the line into Codex (in `D:\Perpfun` with `-m gpt-6-astra`):

---

You are building **PerpFun** from scratch to a hackathon-winning, submission-ready state in `D:\Perpfun` for the Solana Foundation **"Perps and Prediction Markets"** Hackathon (Deadline: Dec 8, 2026 · $50,000 Main Track). Read `ARCHITECTURE.md` first.

Do NOT stop early, do NOT leave stubs or `TODO`s, and do NOT ask for permission on local build/test steps. Work methodically through Phases 1–6 until EVERY item in the Definition of Done passes with verified command output.

### Hard Constraints & Environment
- **WSL 2 (`Ubuntu-24.04`, user `lo`)** has the full verified toolchain: `rustc 1.99.1`, `solana 4.3.2`, `anchor 1.2.1`, `lean 4.36.0`, `lake 5.0.0`, `node`/`npm`.
  - Always prefix WSL commands with:
    `export PATH="$HOME/.cargo/bin:$HOME/.elan/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$HOME/.local/bin:$PATH"`
    `export CARGO_TARGET_DIR="$HOME/.cache/perpfun-target"`
- **16 GB RAM Guardrail:** NEVER run `lake build` and `cargo build-sbf` / `cargo test` in parallel. Always run them strictly sequentially.
- **Scope Discipline (Anti-Creep):**
  - **ONE** perp venue: Toly's live mainnet **`percolator-lean`** (`EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB`, BTC/USD + ETH/USD). Do NOT add Drift/Jupiter/GMTrade integrations.
  - **NO** CPI into `percolator-lean` — read its `Market` account directly by verified byte offsets.
  - **Verify-only Paradigm pm-AMM:** client solves the Gaussian pm-AMM trade off-chain; the Anchor program verifies the fixed-point invariant + strict pool-favorable rounding on-chain in minimal CU.
  - **NO** live mainnet spending/transactions and **NO** committing private keys or `.env` secrets.

---

### Phase 1 — Ground-Truth Constants & Anchor Workspace Setup
1. Fetch the exact, pinned constants from `aeyakovenko/percolator-cli` (`src/lean/constants.ts`, `src/lean/parsers.ts`, and `lean-mainnet-r4.json`):
   - `PERCOLATOR_PROGRAM_ID` (`EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB`)
   - `MARKET_SIZE`, `MAGIC.MARKET`, `K_ZERO`, `PREM_ZERO`, `SLOTS_PER_8H`, `MktOff` (`markPrice`, `lastOracleSlot`, `kLong`, `kShort`, `fundingCfg`, `premiumEwma`)
   - Full mainnet pubkeys for **BTC/USD (id 1)** and **ETH/USD (id 6)**
2. Initialize a clean Anchor 1.2.1 workspace (`programs/perpfun`) + `tests/` + `lean/` + `app/`.
3. Record all verified constants in `programs/perpfun/src/percolator.rs` with unit tests verifying byte-offset decoding.

---

### Phase 2 — On-Chain Solana Program (`programs/perpfun`)
Implement all 6 instructions cleanly, with strict PDA seeds, checked arithmetic (`checked_add`/`checked_sub`/`checked_mul`/`checked_div`, zero `.unwrap()` panics, zero silent `as u64` truncations), and clean custom errors:
1. `create_market(duration_slots, threshold_k_delta, liquidity_l)`:
   - Validates `perp_market.owner == PERCOLATOR_PROGRAM_ID`, `data.len() == MARKET_SIZE`, `magic == MAGIC_MARKET`.
   - Snapshots `start_k_long`, `start_mark_price`, `start_slot`, `end_slot = start_slot + duration_slots`, `threshold_k_delta`.
   - Initializes 1:1 USDC vault PDA, YES & NO SPL token mints (authority = market PDA), and pm-AMM pool state (`L`, reserves `x`, `y`).
2. `mint_complete_set(amount)`:
   - Transfers `amount` USDC from user → vault PDA; mints `amount` YES + `amount` NO to user.
3. `redeem_complete_set(amount)`:
   - Burns `amount` YES + `amount` NO from user; transfers `amount` USDC from vault PDA → user.
4. `swap_pm_amm(buy_yes, amount_in, min_amount_out, expected_new_x, expected_new_y)`:
   - Implements fixed-point Gaussian CDF/PDF lookup table (`lut.rs`, 2048-point or piecewise-linear Q32/Q64) and verifies the Paradigm pm-AMM invariant:
     `(y - x) * Φ((y - x) / L) + L * φ((y - x) / L) - y <= 0` (rounding strictly in the pool's favor so invariant value never decreases for LPs).
   - Enforces exact token conservation and slippage (`amount_out >= min_amount_out`).
5. `settle()`:
   - **100% permissionless** (anyone can call; zero admin/oracle signer).
   - Checks `clock.slot >= market.end_slot` and `perp_market.last_oracle_slot >= market.end_slot` (fresh funding).
   - Computes signed `delta_k: i128 = (end_k_long as i128) - (start_k_long as i128)`.
   - Sets `market.outcome = if delta_k >= market.threshold_k_delta { Outcome::Yes } else { Outcome::No }`.
6. `claim_winnings(amount)`:
   - Requires settled market; burns `amount` of the winning mint; transfers `amount` USDC 1:1 from vault PDA → user.

Run `anchor build` and confirm clean SBF compilation with zero warnings/errors.

---

### Phase 3 — Deterministic LiteSVM Test Suite (Including Live Mainnet Account Clone!)
Write a fast Rust LiteSVM test suite (`programs/perpfun/tests/litesvm_e2e.rs`) covering:
1. Full happy path: `create_market` → `mint_complete_set` → `swap_pm_amm` (both YES and NO directions) → `redeem_complete_set` → `settle` (both YES-wins and NO-wins) → `claim_winnings`.
2. **Live Mainnet `percolator-lean` Clone Test:** Fetch the real mainnet `percolator-lean` BTC/USD account (`4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp`) via public Solana RPC (or save a verified snapshot fixture in `tests/fixtures/` with the exact fetch script), inject it into LiteSVM owned by `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB`, advance slot + mutate `kLong`/`lastOracleSlot`, and prove end-to-end oracle-free settlement.
3. Adversarial tests: fake owner account rejected, bad magic/size rejected, stale `lastOracleSlot` rejected, early settle before `end_slot` rejected, double-settle rejected, claiming losing side rejected, pm-AMM invariant violation rejected, zero-amount & overflow edge cases rejected.

All LiteSVM tests must pass (`cargo test`).

---

### Phase 4 — Formal Verification in Lean 4 + Aristotle (`lean/`)
Build a clean Lake project in `lean/` (`PerpFunSolvency.lean`) modeling the EXACT integer state machine and fixed-point arithmetic of `programs/perpfun`:
1. **Theorem 1 — Global Collateral Solvency (`solvency_preserved`):**
   - For ALL reachable states and ALL valid sequences of `mint_complete_set`, `redeem_complete_set`, `swap_pm_amm`, `settle`, and `claim_winnings`:
     - Pre-settlement: `vault_usdc >= yes_supply ∧ vault_usdc >= no_supply ∧ yes_supply == no_supply` (or exact invariant accounting for pool reserves).
     - Post-settlement: `vault_usdc >= winning_supply`.
   - Consequence: **every winning holder can ALWAYS redeem 1:1 USDC — insolvency is mathematically impossible.**
2. **Theorem 2 — Verify-Only pm-AMM Rounding & No-Free-Lunch (`swap_no_free_lunch`):**
   - Proves that the fixed-point invariant check + pool-favorable rounding guarantees no round-trip swap can extract net positive YES+NO tokens or USDC from the pool.
3. **Theorem 3 — Overflow-Free Funding-Delta Settlement (`funding_delta_sound`):**
   - For ALL `start_k end_k : Nat` with `start_k < 2^64` and `end_k < 2^64`, the `i128` difference `(end_k : Int) - (start_k : Int)` fits strictly within `[-(2^64 - 1), 2^64 - 1]` (never overflows `i128`) and preserves exact monotonicity with respect to `threshold_k_delta`.
4. **Theorem 4 — Settlement Determinism & Terminal Finality (`settle_unique_terminal`):**
   - Once settled, `outcome` is immutable and uniquely determined by `(start_k, end_k, threshold)`.

**Aristotle Integration:**
- Load `.env` if present (`set -a && [ -f .env ] && source .env && set +a`), and check if `ARISTOTLE_API_KEY` or `aristotle` CLI/Python SDK is configured in the environment. Never print or commit `.env` or API keys. If available, submit any non-trivial fixed-point / pm-AMM proof obligations to **Aristotle** to automatically discharge them; otherwise complete all proofs cleanly in Lean 4.36.0 locally.
- **Hard Gate:** Run `lake build` and verify **exit code 0**, **ZERO `sorry`**, **ZERO `admit`**, and **ZERO custom axioms** (`#print axioms` shows only standard Lean axioms `propext`/`Quot.sound`/`Classical.choice`).

---

### Phase 5 — Single-Page Trading & Hedge Frontend (`app/`)
Build a sleek, fast single-page Next.js / Vite + TypeScript frontend (`app/`):
1. Connects to Solana Wallet Adapter (Phantom/Solflare) + configurable RPC (defaults to devnet / OrbitFlare RPC env var).
2. **Live `percolator-lean` Funding Panel:** Fetches live mainnet BTC/USD & ETH/USD `percolator-lean` `Market` accounts (read-only) to display real current `markPrice`, `kLong`, `premiumEwma`, and implied annualized funding rate.
3. **Market Trading Card:** Shows implied YES/NO probability from the pm-AMM, interactive off-chain pm-AMM quote solver, and 1-click **Buy YES / Buy NO / Mint Complete Set / Redeem / Permissionless Settle / Claim Winnings** buttons.
4. **One-Click Funding Hedge Calculator:** User enters their perp position notional (e.g., `$10,000 Long BTC-PERP`) + target funding cap → calculates exact YES share size to cap their 24h funding bleed → executes the YES buy in 1 transaction.
5. **Formal Verification Panel:** Displays the 4 Lean 4 machine-checked theorems (`0 sorry`s) with exact file links and verification status.

Verify `npm run build` succeeds with zero TypeScript or bundler errors.

---

### Phase 6 — Devnet Deploy Script, README & Demo Video Script
1. Write `scripts/deploy_devnet.sh` + `scripts/seed_devnet_market.ts` (creates a live devnet market & seeds initial pm-AMM liquidity cleanly — run on devnet if a funded devnet keypair is present, otherwise verify dry-run/build cleanly).
2. Write a crisp, judge-ready `README.md` with:
   - Plain-English explanation of **Oracle-Free Self-Settling Funding Markets**
   - Architecture diagram (Mermaid)
   - Exact `percolator-lean` mainnet integration table
   - Lean 4 formal verification summary (`lake build` output + `#print axioms`)
   - LiteSVM mainnet-clone test reproduction commands
3. Write `DEMO_SCRIPT.md` — a tight 2.5-minute screen-recording script (no face-cam needed) walking through the live funding rate, hedge calculator, trade, `lake build` proof pass, and permissionless `settle()`.

---

### Definition of Done (ALL Must Pass Before Finishing)
- [ ] `anchor build` succeeds cleanly (SBF `.so` built, 0 errors).
- [ ] `cargo test` (LiteSVM full suite including live mainnet `percolator-lean` BTC/USD clone test) — **100% PASS**.
- [ ] `lake build` in `lean/` — **0 errors, 0 `sorry`s, 0 custom axioms**.
- [ ] `npm run build` in `app/` — **0 TypeScript/build errors**.
- [ ] `README.md`, `DEMO_SCRIPT.md`, and `scripts/deploy_devnet.sh` complete and verified.
- [ ] Print a final verification summary table showing exact command outputs for every gate above.
