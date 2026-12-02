# PerpFun

**Percolator index prediction markets on Solana.** Buy YES or NO on whether the long-side cumulative index crosses a threshold. A public transaction settles the market directly against Percolator once its account contains an observation at or after the market’s end slot. PerpFun adds no oracle operator, committee, or settlement signer.

## How it works

The market deposits one USDC for each YES + NO pair it creates. Traders can burn a complete pair to recover one USDC. After settlement each winning share redeems for one USDC. The creator funds the initial pool with complete sets and can claim the winning inventory after settlement.

A USDC buy mints complete sets and swaps the opposite side into the pool in the same transaction. The client solves for the largest accepted output with integer arithmetic. The program checks the quoted reserves, conservation, minimum output and Gaussian score before moving any pool tokens.

```mermaid
flowchart LR
  BTC["Mainnet BTC/USD Market"] -->|Read-only RPC| UI["Trading page"]
  ETH["Mainnet ETH/USD Market"] -->|Read-only RPC| UI
  UI -->|Wallet signs devnet transaction| P["Anchor program"]
  S["Cluster-local Percolator Market"] -->|Read bytes at pinned offsets| P
  P -->|Mint, redeem, claim| V["USDC vault and outcome mints"]
  P -->|Verify quoted reserve change| A["Gaussian pm-AMM"]
  L["Lean model"] -->|Solvency, swap and settlement proofs| P
```

### Market outcome and hedge scope

YES wins when the signed difference `end_k_long - start_k_long` meets or exceeds the market threshold. The end value comes from the source account read by the first successful settlement transaction. Delayed settlement can include Percolator updates after the end slot. Percolator supplies the underlying observations and must continue to publish them for settlement to proceed.

Percolator’s `kLong` includes the impact of mark-price changes and ADL scaling. Positive funding paid by longs decreases `kLong`. The app’s 24-hour calculator sizes a YES buy for a stated funding-cost scenario and includes the trade premium in both outcome totals. Its target cap applies if YES wins in that scenario. Reversing the trigger leaves the mark-price and ADL effects in the signal. A funding-only product would need an isolated funding accumulator and a payout sized to a defined range of funding expenses. [Pinned Percolator update logic](https://github.com/aeyakovenko/percolator-lean/blob/9431d6216fa59b9db422c14d8bc6898253835937/Percolator/Program.lean#L1087-L1111)

## Mainnet integration

| Field | Verified value |
| --- | --- |
| Percolator program | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` |
| BTC/USD, ID 1 | `4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp` |
| ETH/USD, ID 6 | `74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tEjGwqAbB16` |
| USDC mint | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| Size and magic | 416 bytes, little-endian `0x50544b4d` (`MKTP`) |
| Index and premium biases | `K_ZERO = PREM_ZERO = 2^62` |
| Funding interval and Round 4 config | 72,000 slots / 8h, base +0.01%, deadband ±0.05%, cap ±1% / 8h |

| Byte range | Type | Field |
| --- | --- | --- |
| 0–3 | u32 | Magic |
| 4–5 | u16 | Status |
| 8–15 | u64 | Market ID |
| 112–119 | u64 | `markPrice`, USD E6 |
| 120–127 | u64 | `lastOracleSlot` |
| 304–311 | u64 | `kLong` |
| 312–319 | u64 | `kShort` |
| 400–407 | u64 | Packed `fundingCfg` |
| 408–415 | u64 | Biased signed E6 `premiumEwma` |

The layout and addresses are pinned to percolator-cli commit `290f0e0538a5c50809d02ab199bc7f38a1d5f2b8` and Round 4 program commit `9431d6216fa59b9db422c14d8bc6898253835937`. The dashboard displays an implied simple annualized rate from the packed funding config and EWMA. [Constants](https://github.com/aeyakovenko/percolator-cli/blob/290f0e0538a5c50809d02ab199bc7f38a1d5f2b8/src/lean/constants.ts) · [Parser](https://github.com/aeyakovenko/percolator-cli/blob/290f0e0538a5c50809d02ab199bc7f38a1d5f2b8/src/lean/parsers.ts) · [Round 4 deployment](https://github.com/aeyakovenko/percolator-cli/blob/290f0e0538a5c50809d02ab199bc7f38a1d5f2b8/lean-mainnet-r4.json)

## Build and verify

Use WSL Ubuntu 24.04 with Rust 1.99.1, Agave 4.3.2, Anchor 1.2.1, Lean 4.36.0 and Node 24. Run the Rust and Lean build commands sequentially.

```bash
export PATH="$HOME/.cargo/bin:$HOME/.elan/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$HOME/.local/bin:$PATH"
export CARGO_TARGET_DIR="$HOME/.cache/perpfun-target"
cd /mnt/d/Perpfun
anchor build
cargo test
bash scripts/check_lean.sh
python3 scripts/generate_lut.py --check
npm ci
(cd app && npm test && npm run build)
bash scripts/deploy_devnet.sh --dry-run
```

Anchor keeps its program keypair in the ignored `$CARGO_TARGET_DIR/deploy` directory. When building from a fresh checkout, use `anchor keys sync` after Anchor generates your local keypair, then set `VITE_PERPFUN_PROGRAM_ID` to the new public address for the app. A local program address change does not change the pinned Percolator addresses.

### Mainnet clone in LiteSVM

The checked-in BTC account fixture holds finalized account bytes, owner, context slot, mainnet genesis hash and SHA-256. The tests verify those inputs, run the compiled SBF binary, advance LiteSVM to expiry and inject updates to precisely two source fields. Both outcomes exercise mint, both swap directions, pair redemption, permissionless settlement and a winning claim.

```bash
cargo test live_mainnet_btc_clone -- --nocapture
# Optional. Replace the recorded fixture with a new finalized snapshot.
python3 scripts/fetch_mainnet_fixture.py
```

### Formal verification

[PerpFunSolvency.lean](lean/PerpFunSolvency.lean) contains four statements checked by Lean. The model covers aggregate collateral and SPL supply accounting, including direct token burns and vault donations, then links accepted trades to the exact Q32 interpolation table used by the program.

| Theorem | Guarantee |
| --- | --- |
| `solvency_preserved` | All reachable vault balances cover the outstanding winning supply. Pre-settlement supply plus voluntary burns is tracked on both sides. |
| `swap_no_free_lunch` | Every accepted trade strictly increases the fixed-point score. No swap cycle can withdraw one outcome token while returning the other reserve to its starting balance. |
| `funding_delta_sound` | The difference of any two u64 indices fits in i128. YES at a higher threshold implies YES at every lower threshold. |
| `settle_unique_terminal` | The recorded index and threshold determine the result, and later transitions preserve that record. |

[Lake build and axiom output](lean/build-evidence.txt) includes fingerprints of the checked source files. Aristotle reported five proved properties for the Rust swap arithmetic, covering score bounds and monotonicity, strict improvement, swap cycles and table slope bounds. [Aristotle verification run](https://aristotle.harmonic.fun/projects/d5defb23-8255-4b53-9f05-129b307d9414)

The invariant is Paradigm’s static pm-AMM written as `min(x,y) - L·g(|x−y|/L)`, where `g(z) = φ(z) - zΦ(−z)`. The 2,049-point table uses upward Q32 samples. Convexity and the bound `g'' = φ < 0.4` bound the linear-interpolation error. A swap must exceed the prior score’s upper bound with its own lower bound. [Paradigm pm-AMM](https://www.paradigm.xyz/writing/pm-amm)

## Run the trading page

```bash
cd app
npm run dev
```

The browser reads mainnet BTC and ETH accounts from PublicNode and sends signed transactions exclusively to Solana devnet. Set these Vite environment variables to use your own configuration:

| Option | Value |
| --- | --- |
| `VITE_MAINNET_RPC_URL` | Browser-accessible mainnet RPC, for example an OrbitFlare endpoint |
| `VITE_DEVNET_RPC_URL` | Browser-accessible Solana devnet RPC |
| `VITE_PERPFUN_PROGRAM_ID` | Public program address after a local key sync |
| `VITE_PERPFUN_MARKET` | Optional initial selected market public address |

### Deploy and seed on devnet

```bash
PERPFUN_DEVNET_KEYPAIR=/path/to/devnet-payer.json bash scripts/deploy_devnet.sh
```

The payer needs devnet SOL for rent and fees and devnet USDC for the complete-set seed. The script checks the cluster genesis hash before any transaction, builds a devnet variant in a separate directory and verifies the state after seed confirmation. With no funded payer, the dry run uses RPC reads to validate a Devnet Percolator market and USDC mint, then serializes the seed instruction. This build uses the pinned devnet Percolator deployment `4xw3wdbqbTXWKdxYkSYgfsk3GX2YTbKsiefKwFr9Q6TM`. Use `PERPFUN_DEVNET_SOURCE` to select an actively updated market for live settlement. [Percolator devnet deployment](https://github.com/aeyakovenko/percolator-cli/blob/290f0e0538a5c50809d02ab199bc7f38a1d5f2b8/lean-devnet.json)

See the [2½-minute recording script](DEMO_SCRIPT.md) for the walkthrough.
