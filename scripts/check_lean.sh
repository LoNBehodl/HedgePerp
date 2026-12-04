#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.elan/bin:$PATH"
cd "$(dirname "${BASH_SOURCE[0]}")/../lean"
evidence="$(mktemp)"
trap 'rm -f "$evidence"' EXIT
lake build | tee "$evidence"
python3 - "$evidence" <<'PY'
import hashlib
from pathlib import Path
import re
import sys

log = Path(sys.argv[1]).read_text()
names = {"solvency_preserved", "swap_no_free_lunch", "funding_delta_sound", "settle_unique_terminal"}
matches = re.findall(r"'HedgePerp\.(\w+)' depends on axioms: \[(.*?)\]", log, re.DOTALL)
assert {name for name, _ in matches} == names, "missing theorem axiom report"
for name, raw in matches:
    axioms = {s.strip() for s in raw.split(",")} - {""}
    assert axioms <= {"propext", "Quot.sound", "Classical.choice"}, (name, axioms)
assert "Build completed successfully" in log
for name in ("GaussianTable.lean", "PoolArithmetic.lean", "HedgePerpSolvency.lean"):
    data = Path(name).read_bytes()
    text = data.decode()
    assert not re.search(r"\b(sorry|admit|axiom)\b", text), name
    log += f"sha256 {name} {hashlib.sha256(data).hexdigest()}\n"
Path("build-evidence.txt").write_text(log)
PY
