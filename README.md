# HedgePerp

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

**A fixed-premium hedge on Percolator’s long-side index.**

A trader holds a BTC perpetual long on Percolator and wants protection if its long-side index falls over the next day. In a zero-threshold market, the trader could buy 100 NO shares for a quoted premium of 35 collateral tokens. If the index falls, NO wins and the shares pay 100 tokens. If the index is flat or rises, the shares pay zero. The trader pays the premium either way. These are example amounts. Actual quotes depend on the pool.

**Lean-verified accounting and settlement model.** The model proves that the vault covers winning shares and that a recorded result stays final. [See the four proof results](#what-lean-verifies).

## Replay a completed devnet trade

From a clone, with Node.js 24 and internet access, run:

```sh
node verification/replay.mjs
```

The replay checks four finalized transactions for one BTC market. It confirms the buy, settlement, winning payout, and rejected losing claim. It reads Solana devnet and prints a Solana Explorer link for each step. It needs no package install, wallet, or funds.

| Step | What the chain shows |
| --- | --- |
| [Buy YES](https://explorer.solana.com/tx/4hmFEU7ASwdKraoQgukPyeyzPqstQmFyfCyjqtU6zk5C1wNW8y4NwWNwEkUK6CHsoU7D532ZzDPBZqbMLTLJ4xJA?cluster=devnet) | The buyer paid **5.000000 test collateral tokens** and received **8.560191 YES shares**. |
| [Settle](https://explorer.solana.com/tx/5fZUwqHXEX53heEKfoymTcatnedTxgNqQiTz5Wji9BHyzY4nJuWzJQaj1cNY54jksugYDwGmDWUk6QUPGe2uiRRw?cluster=devnet) | Settlement succeeded. The settled market account records an index change of **+52,585,000** in raw units against a threshold of **0**, so YES won. |
| [Claim YES](https://explorer.solana.com/tx/25QrHL9cYUzHfHhznVRvsvJuEtMKf9mnNN6gJviSVf834RkBVamhFQgY1Xvg9sE4R3ryGp3hXRzxg3ShStnHUkVK?cluster=devnet) | The same buyer burned **8.560191 YES shares** and received **8.560191 test collateral tokens** from the vault. |
| [Claim NO](https://explorer.solana.com/tx/326MCaZ1TV8KQBSTpdbo8TF8piYhN4NWgTZ4NVzNSdLJHzyxWHooNSzR2c1Uo6YQQC5H2c1qfCqZerQyZ7RBLNzE?cluster=devnet) | A NO holder tried to claim. The program returned `LosingSide` (6014) and paid zero. |

This market’s trading window has closed. Transactions are from 2 December 2026. Amounts exclude Solana network fees and use a devnet test mint with no monetary value. The replay fails if any required record is missing or fails a check. [Market account](https://explorer.solana.com/address/E2cKYm78hH4CfzNXmBBWUD3VtvLNYpvzQU77jbCB8NzQ?cluster=devnet) · [Test mint](https://explorer.solana.com/address/65hHyc99K3K2qUsEf9gYaQdLMSqh9LpjVKALRqrw1AAc?cluster=devnet) · [Verification details](verification/README.md)

## What Lean verifies

| Property | What the model proves |
| --- | --- |
| [Vault coverage](lean/HedgePerpSolvency.lean#L149) | After any sequence of accepted market actions, the vault can cover all outstanding winning shares once the market settles. |
| [Swap accounting](lean/HedgePerpSolvency.lean#L8) | Every nonempty sequence of accepted swaps leaves at least one pool reserve above its starting balance. |
| [Index arithmetic](lean/HedgePerpSolvency.lean#L28) | Subtracting two 64-bit index values fits in a signed 128-bit integer. Raising the threshold cannot turn a NO into a YES. |
| [Settlement finality](lean/HedgePerpSolvency.lean#L184) | The recorded index and threshold determine the result. Later accepted actions preserve the settlement record. |

These proofs cover the market model. The replay above verifies the deployed program’s behavior for one completed market. The [recorded Lean build](lean/build-evidence.txt) reports the four results and the exact source hashes. To rerun it, use Lean 4.36.0 and run `cd lean && lake build`.

## How the hedge works

- **Buy.** The price is the premium. In one transaction, HedgePerp deposits the premium in its vault, creates a YES and NO pair per collateral token, and swaps the unwanted shares through its on-chain pool. The app produces the quote. The program checks the swap and the trader’s minimum output.
- **Settle.** The market records Percolator’s long-side index, `kLong`, at creation. Once the market ends and Percolator has posted an observation at or after the end slot, any wallet can submit settlement. The first successful settlement uses the observation present at that time, so a later settlement can include post-window changes. YES wins if the signed change meets or exceeds the set threshold. Otherwise NO wins.
- **Claim.** One winning share redeems for one collateral token. The program rejects a losing claim. The replay uses an operator-updated Percolator devnet market as its source.

Percolator’s long-side index reflects funding, mark-price moves, and forced position reductions (auto-deleveraging). The hedge pays on the combined index change. A trader’s funding expense or total loss can differ from the payout. [Percolator index update logic](https://github.com/aeyakovenko/percolator-lean/blob/9431d6216fa59b9db422c14d8bc6898253835937/Percolator/Program.lean#L1087-L1111)

## Built during the hackathon

The 2 December repository baseline includes the Solana market program, Percolator reader, trading app, tests, and Lean accounting model. The same day’s devnet transactions show the buy-to-payout flow. This submission adds the single-command replay and links the four receipts together. [2 December commit](https://github.com/LoNBehodl/HedgePerp/commit/e779679de2b73733a43de7340492ced7aadc036d)

The prototype uses Anchor, SPL Token, Percolator, LiteSVM, Lean, React, Vite, and Solana wallet adapters. The pricing design draws on Paradigm’s prediction-market automated market maker. [Paradigm pm-AMM](https://www.paradigm.xyz/writing/pm-amm)

## Inspect the implementation

- [Solana program](programs/hedgeperp/src/lib.rs) and [Percolator account reader](programs/hedgeperp/src/percolator.rs)
- [App tests](app/src/amm.test.ts) and [LiteSVM scenarios](programs/hedgeperp/tests/litesvm_e2e.rs)

HedgePerp is a hackathon prototype. The replay uses test tokens on Solana devnet.

## License

HedgePerp is licensed under the [Apache License 2.0](LICENSE). Copyright © 2026 LoNBehodl.
