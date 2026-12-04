#!/usr/bin/env python3
"""Read the finalized Percolator BTC account and record the slot and bytes."""
import base64
import hashlib
import json
import os
from pathlib import Path
from urllib.request import Request, urlopen

address = "4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp"
rpc = os.getenv("HEDGEPERP_MAINNET_RPC", "https://api.mainnet-beta.solana.com")

def call(method, params):
    request = Request(rpc, json.dumps({
        "jsonrpc": "2.0", "id": 1, "method": method, "params": params,
    }).encode(), {"Content-Type": "application/json"})
    with urlopen(request, timeout=30) as response:
        payload = json.load(response)
    if "error" in payload:
        raise SystemExit(f"RPC error: {payload['error'].get('message', 'unknown')}")
    return payload["result"]

genesis = call("getGenesisHash", [])
assert genesis == "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", "expected mainnet"
result = call("getAccountInfo", [address, {"encoding": "base64", "commitment": "finalized"}])
account = result["value"]
assert account["owner"] == "EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB"
encoded, encoding = account["data"]
assert encoding == "base64"
data = base64.b64decode(encoded, validate=True)
assert len(data) == 416 and data[:4] == b"MKTP"
assert int.from_bytes(data[8:16], "little") == 1
fixture = {
    "address": address, "genesisHash": genesis, "contextSlot": result["context"]["slot"],
    "sha256": hashlib.sha256(data).hexdigest(), "account": account,
}
target = Path(__file__).resolve().parents[1] / "tests/fixtures/mainnet-btc-r4.json"
target.write_text(json.dumps(fixture, indent=2) + "\n")
print(f"{target.name}: finalized slot {fixture['contextSlot']}, 416 bytes, SHA-256 {fixture['sha256']}")
