# PerpFun demo · 2:30 screen recording

Before recording, start the trading page and pre-load the build evidence. For live trading, connect a funded devnet wallet and seed an open market. Prepare a second devnet market whose Percolator observation has reached its end slot. If a funded wallet or fresh devnet observation is unavailable, show the corresponding LiteSVM transaction and label it as a simulation.

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:25 | Start on BTC/USD in the funding panel. Point to the mark price, annualized rate and source slot. Switch once to ETH/USD. | “PerpFun reads real Percolator accounts. This is BTC and ETH funding from Solana mainnet. Each observation sits beside the long index used by the market.” |
| 0:25–0:55 | Select BTC. Enter a $10,000 long, a $2 cost cap and a 0.03% assumed 24-hour rate. Show estimated funding, the YES trade cost and the two outcome totals. | “This scenario projects three dollars of funding. The calculator sizes the smallest YES buy whose net payout covers the extra dollar if YES wins. Percolator’s index also moves with price, so both costs are shown.” |
| 0:55–1:20 | Click **Buy YES hedge**. Approve once and open the devnet Explorer receipt after confirmation. If using the simulation, show the YES swap and resulting token balances. | “One transaction mints a collateralized pair and swaps the NO side into the pool. You see the quote before signing, and the program checks it with integer arithmetic.” |
| 1:20–1:48 | Scroll to **Machine-checked guarantees**. Open the solvency proof, then switch to the terminal and show a successful `lake build` and the axiom reports. | “Lean checks the accounting through minting, swaps, pair redemption, settlement and claims. It also checks that a cycle cannot extract pool tokens, that the index difference fits i128 and that a recorded result stays final.” |
| 1:48–2:19 | Select the expired market and click **Permissionless settle** from a second wallet, then show the winning claim. If using LiteSVM, run the command below and show the threshold test and no-signer assertion. | “The program compares the recorded start index to the fresh Percolator observation. Any wallet can pay the fee to settle. Winning shares then redeem one-for-one in USDC.” |
| 2:19–2:30 | Hold on the outcome and the verification panel. | “One venue, two outcomes, and settlement from the account traders already use.” |

```bash
cargo test live_mainnet_btc_clone_settles_yes_at_threshold_with_full_trade_path -- --nocapture
```
