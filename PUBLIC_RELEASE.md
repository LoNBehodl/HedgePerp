# Public release plan (internal; not part of the public copy)

## Drop from the public version

| File | Why |
|---|---|
| `CODEX_GOAL_PROMPT.md` | An internal build prompt ("hackathon-winning", model name, local paths). A judge would read it as prompted-for-a-win |
| `ARCHITECTURE.md` | An internal planning doc with the hackathon target and overclaims ("first oracle-free…", "funding-rate markets"). The README replaces it |
| `DEMO_SCRIPT.md` | An internal recording script. Superseded by the video |
| `LICENSE.proposal.md`, `SECRETS_SCAN.md`, `PUBLIC_RELEASE.md` | Internal notes |
| `scripts/make_public_copy.sh` | Internal tool |

## Add to the public version

- `LICENSE`, the full text for your choice.
- `devnet/`: the live-run evidence. It holds the tx tables, `run-{1,2,3}.json`, `verify_onchain.py`, `live_run.ts` and `source-diff.txt`, with keys excluded. Its sources are in Hunter's `reports/…/devnet/live-run/`.
- Optional, `--with-bytecode-evidence`: `evidence/bytecode/` (claim_winnings Lean files, checker output, OPEN_OBLIGATIONS, dispatcher harness, release ELF). It comes from Hunter's local `reports/`, and Hunter's AGENTS.md keeps `reports/` local, so it is **your call**. It isn't exploit material, and it is the headline differentiator. Without the flag, the README's bytecode rows are replaced by "available on request".

## Steps (you)
1. `bash scripts/make_public_copy.sh --out /workspace/perpfun-public --license apache-2.0 [--with-bytecode-evidence]`
2. Review `/workspace/perpfun-public` (`git -C … show --stat`).
3. Create a new public GitHub repo and push it yourself. The script never creates a repo or pushes.
