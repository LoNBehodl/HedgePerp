# Verify HedgePerp

Run these commands from the root of a clean clone with Node.js 24 and internet access.

```sh
node verification/replay.mjs
```

The replay makes read-only calls to Solana’s public devnet RPC. It checks the cluster identity, four finalized receipts, and the settled market account. It checks the program instructions and token movements against the shared market, including the winning trader’s purchase and claim. The receipt confirms that settlement succeeded. The separate market account supplies the stored index change and threshold. The replay exits with an error on unavailable or mismatched evidence. If the public endpoint is unavailable, `HEDGEPERP_DEVNET_RPC` can point to another devnet RPC that serves the finalized history.

For the app checks, use the same clone:

```sh
npm ci
npm test --workspace app
npm run build --workspace app
```

Expect three passing app test cases and one production build (TypeScript check and Vite bundle). The commands create local `node_modules/` and `app/dist/`. A temporary clone keeps both out of the working checkout.
