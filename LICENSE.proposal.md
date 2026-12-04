# LICENSE proposal (internal; not part of the public copy)

The event rules don't require a license, but a public repo with no license is "all rights reserved", so judges and users technically can't reuse it. Pick one:

| Option | Fits if | Note |
|---|---|---|
| **Apache-2.0 (recommended)** | You want it open with an explicit patent grant, which matters for a DeFi protocol others might build on | Same license as Anchor and Agave. `make_public_copy.sh --license apache-2.0` writes the full text |
| MIT | You want the shortest, most permissive option | Used by the PREDICT pm-AMM and strike-pm. `--license mit` |
| BUSL-1.1 / source-available | You want to keep commercial rights while the code stays readable | Unusual for hackathon judging. Not scripted. Ask a lawyer |

The script fills in the copyright line as `Copyright (c) 2026 <holder>`. Pass `--holder "<name>"`; the default is `LoNBehodl`.
Third-party code: the repo vendors no third-party source. Dependencies are pulled via Cargo, npm and Lake under their own licenses (Anchor Apache-2.0, LiteSVM Apache-2.0, Lean Apache-2.0, React/Vite MIT, @solana/* Apache-2.0/MIT).
