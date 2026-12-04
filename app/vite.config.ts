import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const proofDir = new URL('../lean/', import.meta.url)
const evidence = readFileSync(new URL('build-evidence.txt', proofDir), 'utf8')
const currentProofs = ['GaussianTable.lean', 'PoolArithmetic.lean', 'HedgePerpSolvency.lean'].every((name) => {
  const hash = createHash('sha256').update(readFileSync(new URL(name, proofDir))).digest('hex')
  return evidence.includes(`sha256 ${name} ${hash}`)
})

export default defineConfig({
  plugins: [react()],
  define: { __HEDGEPERP_PROOFS_CURRENT__: JSON.stringify(currentProofs) },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'solana', test: /node_modules\/(?:@solana\/web3\.js|@noble|rpc-websockets|superstruct|borsh)\// },
          ],
        },
      },
    },
  },
})
