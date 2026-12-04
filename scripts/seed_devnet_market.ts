import { readFile } from 'node:fs/promises'
import { clusterApiUrl, Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from '@solana/web3.js'
import { getAccount, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { seedAmount, decimal, units } from '../app/src/amm.ts'
import {
  createMarketIx, decodeMarket, decodeSource, DEVNET_GENESIS, DEVNET_SOURCE_OWNER,
  DEVNET_USDC, derive, findMarket, PROGRAM_ID, SLOTS_PER_24H,
} from '../app/src/protocol.ts'

const dryRun = process.argv.includes('--dry-run')
const checkFunds = process.argv.includes('--check-funds')
const endpoint = process.env.HEDGEPERP_DEVNET_RPC || clusterApiUrl('devnet')
const program = new PublicKey(process.env.HEDGEPERP_PROGRAM_ID || PROGRAM_ID)
const source = new PublicKey(process.env.HEDGEPERP_DEVNET_SOURCE || '2ghvAHYMZ4oh2jjZvbcDAqhj2EqBe7aUxDu4qDgkhytn')
const liquidity = units(process.env.HEDGEPERP_LIQUIDITY_USDC || '1000')
const duration = BigInt(process.env.HEDGEPERP_DURATION_SLOTS || SLOTS_PER_24H)
const threshold = BigInt(process.env.HEDGEPERP_THRESHOLD_K || '0')
const connection = new Connection(endpoint, 'confirmed')

async function main() {
  if (liquidity === null || liquidity <= 0n || duration <= 0n) throw new Error('Liquidity and duration must be positive')
  if (await connection.getGenesisHash() !== DEVNET_GENESIS) throw new Error('Seed RPC must use devnet')
  const [sample, mint, slot] = await Promise.all([
    connection.getAccountInfo(source), connection.getAccountInfo(DEVNET_USDC), connection.getSlot(),
  ])
  if (!sample?.owner.equals(DEVNET_SOURCE_OWNER)) throw new Error('Source is missing or has the wrong devnet Percolator owner')
  if (!mint?.owner.equals(TOKEN_PROGRAM_ID) || mint.data[44] !== 6) throw new Error('Expected the six-decimal devnet USDC mint')
  const sourceData = decodeSource(sample.data)
  if (sourceData.status !== 0 || sourceData.rate8hE6 === null) throw new Error('Choose an active Percolator market that has built-in funding')
  const reserve = seedAmount(liquidity)
  const payerPath = process.env.HEDGEPERP_DEVNET_KEYPAIR
  const payer = payerPath ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(payerPath, 'utf8')))) : Keypair.generate()
  const seed = Keypair.generate()
  const creatorUsdc = getAssociatedTokenAddressSync(DEVNET_USDC, payer.publicKey)
  const market = findMarket(program, source, seed.publicKey)
  const instruction = createMarketIx(program, payer.publicKey, seed.publicKey, source, creatorUsdc, duration, threshold, liquidity)
  const transaction = new Transaction().add(instruction)
  const block = await connection.getLatestBlockhash()
  transaction.feePayer = payer.publicKey
  transaction.recentBlockhash = block.blockhash
  transaction.lastValidBlockHeight = block.lastValidBlockHeight
  const transactionBytes = transaction.serialize({ requireAllSignatures: false }).length
  console.log(`Devnet source ${source.toBase58()} · source slot ${sourceData.oracleSlot} · cluster slot ${slot}`)
  console.log(`Seed: ${decimal(reserve)} USDC for ${decimal(reserve)} YES + NO in the pool · ${transactionBytes} transaction bytes`)
  if (BigInt(slot) - sourceData.oracleSlot > 9_000n) {
    console.log('The devnet Percolator source is behind. Settlement requires a future upstream update at or beyond this market’s end slot.')
  }
  if (!dryRun || checkFunds) {
    if (!payerPath) throw new Error('Set HEDGEPERP_DEVNET_KEYPAIR to a funded devnet wallet')
    const userUsdc = await getAccount(connection, creatorUsdc)
    if (userUsdc.amount < reserve) throw new Error(`Seed wallet needs at least ${decimal(reserve)} devnet USDC`)
  }
  if (dryRun) {
    console.log('Dry run passed. Devnet source and mint validated, market instruction serialized, zero transactions sent.')
    return
  }
  const signature = await sendAndConfirmTransaction(connection, transaction, [payer, seed])
  const created = await connection.getAccountInfo(market)
  if (!created?.owner.equals(program)) throw new Error('Market missing after confirmed seed')
  const snapshot = decodeMarket(market, created.data, program)
  const children = derive(program, market)
  const accounts = await Promise.all([children.vault, children.poolYes, children.poolNo].map((key) => getAccount(connection, key)))
  if (snapshot.x !== reserve || snapshot.y !== reserve || accounts.some((info) => info.amount !== reserve))
    throw new Error('On-chain market or pool differs from the requested seed')
  console.log(`Seed confirmed: ${signature}`)
  console.log(`VITE_HEDGEPERP_MARKET=${market.toBase58()}`)
  console.log(`End slot: ${snapshot.endSlot}`)
}

main().catch((err: Error) => {
  console.error(err.message)
  process.exitCode = 1
})
