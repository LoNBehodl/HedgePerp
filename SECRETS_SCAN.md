# Secrets scan: PerpFun git history (internal; not part of the public copy)

Scanned: `/workspace/PerpFun` (box clone of `github.com/LoNBehodl/PerpFun`), **every commit reachable from any ref** (1 commit, `e779679`, 42 unique blobs), on 2 Dec 2026 ≈19:00 UTC+1. Scanner: `/workspace/perpfun-public-prep/secrets_scan.py`. It prints file, line, rule and a hash fingerprint, never the matched value.

| Check | Result |
|---|---|
| Files with sensitive names in any commit (`.env*`, `id.json`, `*keypair*.json`, `*.pem`, `*.key`) | **0** |
| Solana keypair byte arrays (64 integers) | **0** |
| PEM private keys | **0** |
| 86–88-char base58 strings (64-byte secret keys) | **0** |
| API keys or tokens in URLs (`api-key=`, `token=`, Helius/QuickNode/Alchemy/OrbitFlare URLs) | **0** |
| `private_key=` / `mnemonic=` / `password=` style assignments | **0** |
| AWS / GitHub / `sk-` style keys | **0** |
| 12–24 lowercase-word runs (possible seed phrase) | 3 hits, **all false positives**: English prose in `README.md` lines 7 and 9 and in a doc comment at `lean/PoolArithmetic.lean:185` (checked by hand) |

**Not secrets, but don't publish:**
- `CODEX_GOAL_PROMPT.md` names a local path (`D:\Perpfun`), WSL user `lo`, a model name and an Aristotle API-key variable name (the name only, no value).
- The old `README.md` had `cd /mnt/d/Perpfun`. That's gone from the new README.
- `Anchor.toml` has `wallet = "~/.config/solana/id.json"`. That's a path, not a key; it's fine.

**Outside git (box only; never copied):** devnet keys under `/workspace/perpfun-devnet-live/keys/` (program and test-mint keypairs) and `~/.config/solana/id.json`. `make_public_copy.sh` builds from `git ls-files` plus an explicit evidence allowlist, so untracked files can't leak, and it re-runs this scan on the output and aborts on any non-prose hit.

Verdict: **no secrets in history**. The single commit is safe to publish. The recommended route is still the clean copy, because of the internal files.
