#!/usr/bin/env bash
# Build a clean public copy of PerpFun in a NEW directory with a single honest commit.
# It never creates a GitHub repo, never adds a remote, and never pushes.
# Usage: bash scripts/make_public_copy.sh --out DIR [--license apache-2.0|mit] [--holder NAME] [--with-bytecode-evidence]
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
S="${PERPFUN_SUBMISSION_DIR:-/workspace/Hunter/reports/perpfun/submission-2026-12-02}"
HUNTER="${HUNTER_DIR:-/workspace/Hunter}"
OUT=""; LICENSE_KIND="apache-2.0"; HOLDER="LoNBehodl"; BYTECODE=0
while [[ $# -gt 0 ]]; do case "$1" in
  --out) OUT="$2"; shift 2;; --license) LICENSE_KIND="$2"; shift 2;; --holder) HOLDER="$2"; shift 2;;
  --with-bytecode-evidence) BYTECODE=1; shift;; *) echo "unknown arg $1" >&2; exit 2;; esac; done
[[ -n "$OUT" ]] || { echo "--out DIR is required" >&2; exit 2; }
[[ ! -e "$OUT" ]] || { echo "refusing: $OUT already exists" >&2; exit 1; }

DROP='^(CODEX_GOAL_PROMPT\.md|ARCHITECTURE\.md|DEMO_SCRIPT\.md|LICENSE\.proposal\.md|SECRETS_SCAN\.md|PUBLIC_RELEASE\.md|scripts/make_public_copy\.sh)$'
mkdir -p "$OUT"
# 1. tracked files only (untracked keys, .env, node_modules can't leak), minus internal files
( cd "$SRC" && git ls-files --cached ) | grep -Ev "$DROP" | sort -u > "$OUT/.filelist"
( cd "$SRC" && tar -cf - -T "$OUT/.filelist" ) | ( cd "$OUT" && tar -xf - ); rm -f "$OUT/.filelist"
# Overlay the working-tree README (the judge-ready rewrite is uncommitted in the private clone)
cp "$SRC/README.md" "$OUT/README.md"

# 2. devnet live-run evidence (public on-chain data; no keys)
L="$S/devnet/live-run"; mkdir -p "$OUT/devnet"
for f in README.md run-1.json run-2.json run-3.json verify_onchain.py live_run.ts source-diff.txt verify-onchain.log verify-onchain-run2.log verify-onchain-run3.log; do
  cp "$L/$f" "$OUT/devnet/"
done
sed -i 's#(`../../elf/release.so`)#(build with `anchor build`)#; s#Proofs (`../../proof/`)#Proofs (`evidence/bytecode/`)#; s#(`../../elf/devnet.so`)#(`anchor build -- --features devnet`)#' "$OUT/devnet/README.md"
python3 -c '
from pathlib import Path
import sys
p=Path(sys.argv[1]); t=p.read_text()
t=t.replace("/workspace/PerpFun/","a/").replace("/workspace/perpfun-devnet-live/src/","b/")
p.write_text(t)
' "$OUT/devnet/source-diff.txt"

# 3. optional bytecode evidence (owner decision: include the release-bytecode proofs)
if [[ $BYTECODE == 1 ]]; then
  E="$OUT/evidence/bytecode"; mkdir -p "$E/claim/parts" "$E/elf" "$E/harness"
  cp "$S"/proof/claim/{ClaimWinnings.lean,ClaimWinnings.lean.in,ClaimDecode.lean,gen_claim_lean.py,certs.py,split_parts.py,check.sh,checker-output.log} "$E/claim/"
  cp "$S"/proof/claim/parts/*.lean "$E/claim/parts/"
  cp "$S/proof/OPEN_OBLIGATIONS.md" "$E/"
  cp "$S/elf/release.so" "$S/elf/release.text.bin" "$E/elf/"
  # Do not copy the Hunter harness README: it has /mnt/d/Hunter and reports/ paths.
  cp "$HUNTER"/harnesses/perpfun/{Dispatch.lean,Settlement.lean,InstructionModel.lean} "$E/harness/"
  [[ "$(sha256sum "$E/elf/release.so" | cut -d' ' -f1)" == a4eec49fdd45410a6850492ac8de2f022ba2273f3999d860248f790f2e104e61 ]]
  python3 -c '
from pathlib import Path
import sys
E=Path(sys.argv[1])
sh=E/"claim/check.sh"; t=sh.read_text()
t=t.replace("S=\"$(cd \"$here/../..\" && pwd)\"", "S=\"$(cd \"$here/..\" && pwd)\"")
if "Public layout" not in t:
    t=t.replace("# and decode-check every handler instruction against the pinned release .text.",
                "# and decode-check every handler instruction against the pinned release .text.\n# Public layout: evidence/bytecode/{claim,elf}. Run: bash evidence/bytecode/claim/check.sh")
sh.write_text(t)
o=(E/"OPEN_OBLIGATIONS.md").read_text()
repls=[
 ("bash /workspace/Hunter/reports/perpfun/submission-2026-12-02/proof/claim/check.sh","bash evidence/bytecode/claim/check.sh"),
 ("`harnesses/perpfun/Dispatch.lean`","`evidence/bytecode/harness/Dispatch.lean`"),
 ("`proof/claim/ClaimWinnings.lean`","`evidence/bytecode/claim/ClaimWinnings.lean`"),
 ("`bash proof/claim/check.sh` → `proof/claim/checker-output.log`.","`bash evidence/bytecode/claim/check.sh` → `evidence/bytecode/claim/checker-output.log`."),
 ("Full log: `claim/checker-output.log`.","Full log: `evidence/bytecode/claim/checker-output.log`."),
]
for a,b in repls:
    o=o.replace(a,b)
o=o.replace("`proof/claim/","`evidence/bytecode/claim/")
# strip any leftover unpackaged disasm/regenerate recipe and demo-log path
import re
o=re.sub(r"# regenerate the table.*?python3 (?:proof|evidence/bytecode)/claim/gen_claim_lean.py\n","",o,flags=re.S)
o=o.replace("- The demo (`demo/demo-run-1.log`): exact before/after balances, two rejections with byte-identical account snapshots.","- LiteSVM tests (`cargo test`) cover exact payout and rollback; a local rehearsal recorded two rejections with unchanged account snapshots.")

# drop the internal regenerate recipe that points at unpackaged disasm tools
old="```bash\nbash evidence/bytecode/claim/check.sh\n# regenerate the table and certificates from the ELF:\n#   lake env lean --run proof/disasm/DumpDecode.lean elf/release.text.bin > proof/disasm/release.qed.txt   (in the qedsvm checkout)\n#   python3 evidence/bytecode/claim/gen_claim_lean.py\n```"
new="```bash\nbash evidence/bytecode/claim/check.sh\n```\n\nRegeneration of the instruction table from a disassembly is not packaged. `check.sh` re-checks the committed Lean against the pinned `.text`."
if old in o: o=o.replace(old,new)
(E/"OPEN_OBLIGATIONS.md").write_text(o)
print("patched check.sh and OPEN_OBLIGATIONS.md")
' "$E"
  cat > "$E/README.md" << 'EOR'
# Release-bytecode evidence

These files are the kernel-checked facts about the **release** ELF
`a4eec49fdd45410a6850492ac8de2f022ba2273f3999d860248f790f2e104e61`
(sBPF v3). They do **not** apply to the deployed devnet-live binary `59e23e19…`.

| Path | What it is |
|---|---|
| [`OPEN_OBLIGATIONS.md`](OPEN_OBLIGATIONS.md) | What is kernel-checked, and the seven open obligations (O1–O7) |
| [`claim/`](claim/) | `claim_winnings` theorems, the 14 split parts, and `check.sh` |
| [`claim/checker-output.log`](claim/checker-output.log) | Log of a successful run ("ALL PARTS CHECKED") |
| [`elf/release.so`](elf/release.so) | The pinned release binary (bit-for-bit `anchor build` output) |
| [`harness/Dispatch.lean`](harness/Dispatch.lean) | Dispatcher routes all six Anchor instructions |
| [`harness/Settlement.lean`](harness/Settlement.lean) | Register-level settlement outcome expression |
| [`harness/InstructionModel.lean`](harness/InstructionModel.lean) | Model-level refinement lemmas (imports `lean/PerpFunSolvency.lean`) |

The live devnet transaction table is in the root [`README.md`](../../README.md#live-on-devnet) and in [`devnet/README.md`](../../devnet/README.md).

## Re-check `claim_winnings` (`check.sh`)

`bash evidence/bytecode/claim/check.sh` pins the ELF hash, rebuilds the split parts, kernel-checks each theorem, and re-decodes all 862 handler instructions against `elf/release.text.bin`.

**Dependencies (not vendored):**

1. [elan](https://github.com/leanprover/elan) with **Lean 4.30.0** (qedsvm's toolchain; this is not the Lean 4.36.0 used by `lean/PerpFunSolvency.lean`).
2. [qedsvm](https://github.com/QEDGen/qedsvm) **v0.14.0** at commit `6c9db2ca0d036159918911df24ec3fc17c0c8fb5`, already `lake build`'d so `lake env lean` works.

```bash
# one-time: clone and build qedsvm (several minutes the first time)
git clone https://github.com/QEDGen/qedsvm.git "$HOME/.cache/perpfun-qedsvm-v0.14.0"
git -C "$HOME/.cache/perpfun-qedsvm-v0.14.0" checkout 6c9db2ca0d036159918911df24ec3fc17c0c8fb5
( cd "$HOME/.cache/perpfun-qedsvm-v0.14.0" && lake build )

# from the repo root
bash evidence/bytecode/claim/check.sh
# or: PERPFUN_QEDSVM_DIR=/path/to/qedsvm bash evidence/bytecode/claim/check.sh
```

The script `cd`s into the qedsvm checkout and runs `lake env lean` on each file under `claim/parts/`, so those files can `import SVM.SBPF.Decode`. A full run takes on the order of tens of minutes and needs several GB of RAM; run the parts sequentially and do not start a `lake build` of the PerpFun model at the same time. Success prints `ALL PARTS CHECKED`.

`Dispatch.lean` and `Settlement.lean` are checked the same way (`cd "$PERPFUN_QEDSVM_DIR" && lake env lean <file>`). `InstructionModel.lean` additionally needs the PerpFun Lean model on the path (`lean/PerpFunSolvency.lean`, Lean 4.36.0).
EOR
else
  python3 -c '
import re,sys
p=sys.argv[1]; s=open(p).read()
s=re.sub(r"<!-- BYTECODE:BEGIN -->.*?<!-- BYTECODE:END -->\n", "| Release-bytecode checks (dispatcher, claim_winnings payout ordering) | **Proved** in a separate harness | available on request |\n", s, flags=re.S)
open(p,"w").write(s)
' "$OUT/README.md"
fi
sed -i '/<!-- BYTECODE:\(BEGIN\|END\) -->/d; /<!-- LO: /d' "$OUT/README.md"

# 4. LICENSE
Y=2026
case "$LICENSE_KIND" in
  mit) cat > "$OUT/LICENSE" <<LIC
MIT License

Copyright (c) $Y $HOLDER

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
LIC
  ;;
  apache-2.0)
    curl -fsSL https://www.apache.org/licenses/LICENSE-2.0.txt -o "$OUT/LICENSE"
    printf '\nCopyright %s %s\n\nLicensed under the Apache License, Version 2.0 (see LICENSE).\n' "$Y" "$HOLDER" > "$OUT/NOTICE";;
  *) echo "unsupported license $LICENSE_KIND" >&2; exit 2;;
esac

# 5. safety: re-scan the output tree for secrets and leaked internal paths; abort on a hit
python3 -c '
import re,sys,os
root=sys.argv[1]; bad=[]
rules=[re.compile(r"\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]"), re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
 re.compile(r"(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{86,88}(?![1-9A-HJ-NP-Za-km-z])"),
 re.compile(r"(?i)(api[-_]?key|apikey|token|secret)=[A-Za-z0-9_\-]{16,}"), re.compile(r"gh[pousr]_[A-Za-z0-9]{36,}"), re.compile(r"sk-[A-Za-z0-9_\-]{20,}")]
names=re.compile(r"(?i)(^|/)(\.env(\..*)?|id\.json|.*keypair.*\.json|.*\.pem|.*\.key)$")
leaks=re.compile(r"/workspace/Hunter|/mnt/d/Hunter|D:\\\\Hunter|/workspace/perpfun-devnet-live|CODEX_GOAL_PROMPT")
for d,_,fs in os.walk(root):
    if "/.git" in d: continue
    for f in fs:
        p=os.path.join(d,f); rel=os.path.relpath(p,root)
        if names.search(rel): bad.append((rel,"sensitive filename"))
        try: t=open(p,encoding="utf-8").read()
        except Exception: continue
        for i,r in enumerate(rules):
            for m in r.finditer(t):
                if i==2 and (rel.startswith("devnet/") or "explorer.solana.com/tx/"+m.group(0) in t or rel=="README.md"): continue
                bad.append((rel,f"rule{i}"))
        for m in leaks.finditer(t):
            bad.append((rel,"leaked-path:"+m.group(0)))
if bad:
    print("SECRET/PATH SCAN FAILED:", *bad[:30], sep="\n  "); sys.exit(1)
print("secret and path scan of output: clean")
' "$OUT"

# 6. single honest commit; no remote
cd "$OUT"
git init -q -b main
git add -A
GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-$HOLDER}" GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-$HOLDER}" \
GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-163877520+LoNBehodl@users.noreply.github.com}" GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-163877520+LoNBehodl@users.noreply.github.com}" \
git commit -q -m "PerpFun: Percolator-index prediction markets on Solana

Built for the Solana Foundation Perps and Prediction Markets hackathon (1-8 Dec 2026).
Development history is squashed into this single commit for publication.
Includes the Anchor program, app, LiteSVM tests, Lean proofs, release-bytecode evidence and devnet run evidence."
git remote -v | grep . && { echo "unexpected remote" >&2; exit 1; } || true
echo "created $OUT ($(git ls-files | wc -l) files, 1 commit, no remote). Review it, then create the GitHub repo and push yourself."
