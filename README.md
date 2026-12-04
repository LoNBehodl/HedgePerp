# PerpFun

**Hedge markets for perp traders that settle from the perp's own on-chain index.**
PerpFun lists YES/NO markets on Percolator's long-side index `kLong`. Any wallet can settle a market from Percolator's account bytes once the market expires. PerpFun adds no oracle, no committee and no admin settle key.

- **Live on Solana devnet:** 3 markets settled, both outcomes paid, losing claims rejected on-chain ([evidence](#live-on-devnet)).
- **Checked down to the binary:** the release program rebuilds bit-for-bit, and its payout path is kernel-checked in Lean against the compiled sBPF ([verification](#verification)).
- **Built for the Solana Foundation "Perps and Prediction Markets" hackathon, 1–8 Dec 2026** ([what was built](#built-during-the-hackathon)).

## Who it's for

A trader holding a long on [Percolator](https://github.com/aeyakovenko/percolator-lean) pays for it through `kLong`, which moves with funding, price and ADL. Today the only hedge is closing the position. PerpFun lets them buy YES or NO on how that index moves over a window. Any perp venue whose state is a public account gets the same markets on itself without running an oracle.

## How it works

```mermaid
flowchart LR
  Src["Percolator market account"] -->|"start kLong at create<br/>end kLong at settle"| P["PerpFun program"]
  T["Trader"] -->|"buy YES/NO: mint pair + pm-AMM swap (1 tx)"| P
  Anyone["Any wallet"] -->|"settle (no signer)"| P
  P -->|"burn winning shares, pay 1:1"| T
  L["Lean proofs"] -.->|"accounting model + release bytecode facts"| P
```

1. `create_market` snapshots `kLong`, sets an end slot and a threshold, and seeds a pool with complete sets.
2. A buy mints YES+NO pairs, each backed 1:1 by the collateral in a program vault, and swaps the unwanted side into a static Gaussian pm-AMM pool (in the style of [Paradigm's pm-AMM](https://www.paradigm.xyz/writing/pm-amm)). The client solves the trade, and the program re-checks conservation, slippage and a pool-favorable fixed-point invariant before moving tokens.
3. After the end slot, once Percolator has posted an observation at or after it, **anyone** calls `settle`. YES wins iff `end_kLong − start_kLong ≥ threshold`.
4. `claim_winnings` burns winning shares and pays 1:1 from the vault. A losing claim fails with `LosingSide`.

### Market outcome and what the index measures

YES wins when the signed difference `end_k_long - start_k_long` meets or exceeds the market threshold. The end value comes from the source account read by the first successful settlement transaction. Delayed settlement can include Percolator updates after the end slot. Percolator supplies the underlying observations and must continue to publish them for settlement to proceed.

Percolator’s `kLong` includes the impact of mark-price changes and ADL scaling. Positive funding paid by longs decreases `kLong`. The app’s 24-hour calculator sizes a YES buy for a stated funding-cost scenario and includes the trade premium in both outcome totals. Its target cap applies if YES wins in that scenario. Reversing the trigger leaves the mark-price and ADL effects in the signal. A funding-only product would need an isolated funding accumulator and a payout sized to a defined range of funding expenses. [Pinned Percolator update logic](https://github.com/aeyakovenko/percolator-lean/blob/9431d6216fa59b9db422c14d8bc6898253835937/Percolator/Program.lean#L1087-L1111)

## Live on devnet

Real transactions on 2 Dec 2026. You can re-check them with `python3 devnet/verify_onchain.py devnet/run-3.json`.

| | |
|---|---|
| Program | [`E3q82TTN589oo9mNDUFYg7rz3XQDpWFqPzFCEp6zKEvd`](https://explorer.solana.com/address/E3q82TTN589oo9mNDUFYg7rz3XQDpWFqPzFCEp6zKEvd?cluster=devnet) |
| Deployed ELF SHA-256 | `59e23e19e9f13fd83be28bd05a0be2640126f9e6df38cf0e3258d0e629a03173`: the `--features devnet` build with two constants set (program ID and collateral mint, see `devnet/source-diff.txt`) |
| Collateral | **Test mint** `65hHyc99K3K2qUsEf9gYaQdLMSqh9LpjVKALRqrw1AAc`, not Circle USDC |
| Source | Percolator devnet BTC market `H4RRiXZPurnUkmpop4ePyXgFjdFEDSM6BTE3aQH3VB7K`, an operator-cranked test deployment |

| Run | Outcome (ΔkLong) | Settle (permissionless) | Losing claim, rejected | Winning claim |
|---|---|---|---|---|
| 1 | NO (−191,610,000) | [63su8y…](https://explorer.solana.com/tx/63su8y63scWBfT6n3QAkAgJP4RddGcB2XBajqof7eRgADTsvXsHvBxLNcg4SfoM17efCyN1DtE6Z6CiXhsXjHdGr?cluster=devnet) | [5Lzonu…](https://explorer.solana.com/tx/5Lzonuef9jhDeUU8ogvEJFV9H6HmXGLtwg5s4392y1A6W4mKqmauoV3UvpsSVHw7o15oz5QnzWbyjD5UYZTcDtzg?cluster=devnet) | [3yWxyi…](https://explorer.solana.com/tx/3yWxyiHvZaHg3UkgGxmBVjQz9wSFyva6Yuk7YAvXkbgGGEmeLrFLe1dRjcsGvtE3HfyUWLhUe68FpuNtAnLwwEMu?cluster=devnet): 11.291199 paid |
| 2 | NO (−6,685,000) | [4azunC…](https://explorer.solana.com/tx/4azunC8DfXNF33UJTS2EP2cNZZmxh7LCQYFUL5pZTUxysGsA4x7KUqRkAVAqCqWZKFmKK8tkQDYSeDJ8XdC3cS5k?cluster=devnet) | [q6V1XQ…](https://explorer.solana.com/tx/q6V1XQdksL9FSdLViN71rLejbtWdrMPfzjuVwvni91q5MRhrzV5MNNTjdeTwqudabiMHk5yrsqMTeZrhvv4ojBW?cluster=devnet) | [5dg7t4…](https://explorer.solana.com/tx/5dg7t4kz1UjpfBkHMkmXjhyRShaLP8CytyP2pAcr3inWEhZnXGqUG51Dr1cjHDTBLpRuKEUB68BdC7WWsLrgKfJo?cluster=devnet): 11.291199 paid |
| 3 | **YES** (+52,585,000) | [5fZUwq…](https://explorer.solana.com/tx/5fZUwqHXEX53heEKfoymTcatnedTxgNqQiTz5Wji9BHyzY4nJuWzJQaj1cNY54jksugYDwGmDWUk6QUPGe2uiRRw?cluster=devnet) | [326MCa…](https://explorer.solana.com/tx/326MCaZ1TV8KQBSTpdbo8TF8piYhN4NWgTZ4NVzNSdLJHzyxWHooNSzR2c1Uo6YQQC5H2c1qfCqZerQyZ7RBLNzE?cluster=devnet) | [25QrHL…](https://explorer.solana.com/tx/25QrHL9cYUzHfHhznVRvsvJuEtMKf9mnNN6gJviSVf834RkBVamhFQgY1Xvg9sE4R3ryGp3hXRzxg3ShStnHUkVK?cluster=devnet): 8.560191 paid |

In each run, two fresh wallets put 5 test-USDC on opposite sides. The winner was paid exactly one token per winning share, and the vault stayed equal to the outstanding winning supply. Settlement used about 15k compute units.

## How it differs

- **Settlement source:** self-settling price markets on Solana typically resolve from an external feed such as Pyth. PerpFun settles on the perp venue's own state, the same index that marks a long's position. The hedge pays on the number the trader is charged on, and the venue needs no extra oracle.
- **AMM:** PerpFun checks its pm-AMM inside its own program, using the same 2,049-entry table the Lean proofs are about. It doesn't delegate pricing to another program.
- **Verification target:** the proofs are about the compiled program binary that `anchor build` produces from this repo, not a separately generated kernel.

## Verification

| Claim | Status | Where |
|---|---|---|
| Vault always covers winning shares; no swap cycle extracts tokens; index deltas fit i128; settlement is terminal | **Proved** (Lean 4, model) | [`lean/PerpFunSolvency.lean`](lean/PerpFunSolvency.lean), [`lean/build-evidence.txt`](lean/build-evidence.txt) |
| Release binary `a4eec49f…` rebuilds bit-for-bit from this repo | **Tested** (rebuilt on a clean box) | `anchor build && sha256sum …/perpfun.so` |
| 17 Rust + LiteSVM tests on the release binary, including rollback when a later CPI fails, run against a finalized mainnet BTC account snapshot | **Tested** | `cargo test` |
<!-- BYTECODE:BEGIN -->
| Dispatcher routes all six instructions in the release binary | **Proved** (Lean + qedsvm, over the decoded instruction table) | [`evidence/bytecode/harness/Dispatch.lean`](evidence/bytecode/harness/Dispatch.lean) |
| `claim_winnings` in the release binary transfers only after the burn returns Ok, burns only from a settled market with the derived winning mint, and both CPIs use the amount from the instruction args | **Proved** (kernel-checked control- and data-flow facts); exact payout and rollback are **proved conditionally** | [`evidence/bytecode/claim/`](evidence/bytecode/claim/), [`OPEN_OBLIGATIONS.md`](evidence/bytecode/OPEN_OBLIGATIONS.md) |
<!-- BYTECODE:END -->
| Live behaviour on devnet | **Tested** | [Live on devnet](#live-on-devnet) |

**Still open, stated plainly:** a full bytecode-to-model proof of every handler. The bytecode facts above rest on seven named obligations: the zero-amount guard, frame integrity, CPI wrapper semantics, call/return, result plumbing, Anchor account binding, and qedsvm ≈ Agave. The proofs cover the **release** binary, and the devnet binary differs from it by two constants. Closeness of the Q32 table to the real Gaussian is numerical, not proved.

To re-check the claim_winnings bytecode theorems against the pinned release ELF, see [`evidence/bytecode/README.md`](evidence/bytecode/README.md) and run `bash evidence/bytecode/claim/check.sh`. The live-run transaction table is under [Live on devnet](#live-on-devnet), with the raw logs in [`devnet/`](devnet/).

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

Toolchain: Rust 1.99.1, Agave 4.3.2 (cargo-build-sbf 4.4.0, platform-tools v1.57), Anchor 1.2.1, Lean 4.36.0, Node 24. Run the Rust and Lean builds one after the other, not in parallel.

```bash
export CARGO_TARGET_DIR="$HOME/.cache/perpfun-target"
anchor build                         # release ELF; sha256 should be a4eec49f…
cargo test                           # 17 tests on the release ELF (LiteSVM)
bash scripts/check_lean.sh           # Lean proofs + axiom report
python3 scripts/generate_lut.py --check
npm ci && (cd app && npm test && npm run build)
bash scripts/deploy_devnet.sh --dry-run
```

Anchor keeps its program keypair in the ignored `$CARGO_TARGET_DIR/deploy` directory. With a fresh checkout, run `anchor keys sync` and set `VITE_PERPFUN_PROGRAM_ID`.

### Run the app

```bash
cd app && npm run dev
```

The page reads mainnet BTC and ETH Percolator accounts (read-only) and sends signed transactions only to devnet. Settings: `VITE_MAINNET_RPC_URL`, `VITE_DEVNET_RPC_URL`, `VITE_PERPFUN_PROGRAM_ID`, `VITE_PERPFUN_MARKET`.

### Deploy on devnet

```bash
PERPFUN_DEVNET_KEYPAIR=/path/to/devnet-payer.json bash scripts/deploy_devnet.sh
```

The script checks the genesis hash before sending anything, builds the devnet variant separately, and verifies state after seeding. Use `PERPFUN_DEVNET_SOURCE` to pick an actively updated Percolator devnet market.

## Built during the hackathon
<!-- LO: confirm before publishing that no code predates 1 Dec 2026 -->

Everything in this repository was written for the hackathon (1–8 Dec 2026): the Anchor program (six instructions), the pm-AMM check and its table, the Percolator reader, the trading page, the LiteSVM tests and mainnet fixture, the Lean proofs, the bytecode evidence and the devnet run. The history is squashed into a single commit for publication.

**Open-source components used:** Anchor, SPL Token, LiteSVM, the Agave toolchain, Lean 4, qedsvm (decoder and semantics for the bytecode checks), @solana/web3.js, @solana/spl-token, the Solana wallet adapters, React and Vite. Design references: Paradigm's pm-AMM paper, plus Percolator's account layout from `aeyakovenko/percolator-cli`. PerpFun reads Percolator accounts and never calls into the program.

## Status and safety

This is a hackathon prototype, unaudited, and runs on devnet only. Do not use it with real funds.
