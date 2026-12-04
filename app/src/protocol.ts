import { Buffer } from 'buffer'
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import type { AccountMeta } from '@solana/web3.js'
import { TOKEN_PROGRAM_ID } from '@solana/spl-token'
import type { Pool, Quote } from './amm.ts'

export const PROGRAM_ID = new PublicKey('Ee9rRXtz4cbAELgBQsgV2brnS4o66WQSYuEiZ9jV9zzW')
export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
export const DEVNET_SOURCE_OWNER = new PublicKey('4xw3wdbqbTXWKdxYkSYgfsk3GX2YTbKsiefKwFr9Q6TM')
export const MAINNET_SOURCE_OWNER = new PublicKey('EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB')
export const DEVNET_USDC = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU')
export const MARKETS = [
  { symbol: 'BTC', marketId: 1n, key: new PublicKey('4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp') },
  { symbol: 'ETH', marketId: 6n, key: new PublicKey('74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tEjGwqAbB16') },
] as const
const BIAS = 1n << 62n
export const SLOTS_PER_24H = 216_000n

export function decodeSource(data: Buffer) {
  if (data.length !== 416 || data.readUInt32LE(0) !== 0x50544b4d) throw new Error('Invalid Percolator market layout')
  const fundingCfg = data.readBigUInt64LE(400)
  const premiumE6 = data.readBigUInt64LE(408) - BIAS
  const base = fundingCfg & 0xffffn
  const band = (fundingCfg >> 16n) & 0xffffn
  const cap = ((fundingCfg >> 32n) & 0xffffn) * 100n
  const clamp = (n: bigint, lo: bigint, hi: bigint) => n < lo ? lo : n > hi ? hi : n
  return {
    id: data.readBigUInt64LE(8), status: data[4],
    markPrice: data.readBigUInt64LE(112),
    oracleSlot: data.readBigUInt64LE(120), kLong: data.readBigUInt64LE(304) - BIAS, premiumE6,
    rate8hE6: fundingCfg === 0n ? null : clamp(premiumE6 + clamp(base - premiumE6, -band, band), -cap, cap),
  }
}

export const MARKET_DISCRIMINATOR = Buffer.from('dbbed53700e3c69a', 'hex')
export const MARKET_SIZE = 194

const publicKeyAt = (data: Buffer, offset: number) => new PublicKey(data.subarray(offset, offset + 32))
const uint64 = (value: bigint) => {
  const data = Buffer.alloc(8)
  data.writeBigUInt64LE(value)
  return data
}
const int128 = (value: bigint) => {
  if (value < -(1n << 127n) || value >= (1n << 127n)) throw new RangeError('Threshold is outside i128')
  const encoded = BigInt.asUintN(128, value)
  return Buffer.concat([uint64(encoded & ((1n << 64n) - 1n)), uint64(encoded >> 64n)])
}

export type Market = Pool & {
  key: PublicKey; source: PublicKey; creator: PublicKey; seed: PublicKey
  startK: bigint; startMark: bigint; startSlot: bigint; endSlot: bigint
  threshold: bigint; outcome: 'Open' | 'YES' | 'NO'; endK: bigint; endOracleSlot: bigint
}

export function decodeMarket(key: PublicKey, data: Buffer, program: PublicKey): Market {
  if (data.length !== MARKET_SIZE || !data.subarray(0, 8).equals(MARKET_DISCRIMINATOR))
    throw new Error('Invalid HedgePerp market layout')
  const source = publicKeyAt(data, 8)
  const seed = publicKeyAt(data, 72)
  const [derived, bump] = PublicKey.findProgramAddressSync([Buffer.from('market'), source.toBytes(), seed.toBytes()], program)
  if (!derived.equals(key) || bump !== data[193]) throw new Error('Invalid HedgePerp market address')
  const outcome = (['Open', 'YES', 'NO'] as const)[data[176]]
  if (!outcome) throw new Error('Invalid market outcome')
  const u64 = (offset: number) => data.readBigUInt64LE(offset)
  return {
    key, source, seed, creator: publicKeyAt(data, 40), startK: u64(104), startMark: u64(112),
    startSlot: u64(120), endSlot: u64(128), threshold: BigInt.asIntN(128, (u64(144) << 64n) | u64(136)),
    liquidity: u64(152), x: u64(160), y: u64(168), outcome, endK: u64(177), endOracleSlot: u64(185),
  }
}

export function findMarket(program: PublicKey, source: PublicKey, seed: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from('market'), source.toBytes(), seed.toBytes()], program)[0]
}

export function derive(program: PublicKey, market: PublicKey) {
  const child = (name: string) => PublicKey.findProgramAddressSync([Buffer.from(name), market.toBytes()], program)[0]
  return { vault: child('vault'), yes: child('yes'), no: child('no'), poolYes: child('pool_yes'), poolNo: child('pool_no') }
}

const readonly = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false })
const writable = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true })
const signer = (pubkey: PublicKey, isWritable = false): AccountMeta => ({ pubkey, isSigner: true, isWritable })
function instruction(programId: PublicKey, hex: string, keys: AccountMeta[], data: Buffer[] = []) {
  return new TransactionInstruction({ programId, keys, data: Buffer.concat([Buffer.from(hex, 'hex'), ...data]) })
}

export function createMarketIx(
  program: PublicKey, creator: PublicKey, seed: PublicKey, source: PublicKey, creatorUsdc: PublicKey,
  duration: bigint, threshold: bigint, liquidity: bigint,
) {
  const market = findMarket(program, source, seed)
  const { vault, yes, no, poolYes, poolNo } = derive(program, market)
  return instruction(program, '67e261ebc8bcfbfe', [
    signer(creator, true), signer(seed), readonly(source), writable(market), readonly(DEVNET_USDC),
    writable(creatorUsdc), writable(vault), writable(yes), writable(no), writable(poolYes), writable(poolNo),
    readonly(TOKEN_PROGRAM_ID), readonly(SystemProgram.programId),
  ], [uint64(duration), int128(threshold), uint64(liquidity)])
}

export type UserTokens = { usdc: PublicKey; yes: PublicKey; no: PublicKey }

export function completeSetIx(program: PublicKey, market: Market, user: PublicKey, tokens: UserTokens, amount: bigint, mint: boolean) {
  const { vault, yes, no } = derive(program, market.key)
  return instruction(program, mint ? '46de8294ea67893d' : '49dcb0a8411046ef', [
    signer(user), readonly(market.key), writable(vault), writable(yes), writable(no),
    writable(tokens.usdc), writable(tokens.yes), writable(tokens.no), readonly(TOKEN_PROGRAM_ID),
  ], [uint64(amount)])
}

export function swapIx(program: PublicKey, market: Market, user: PublicKey, tokens: UserTokens, buyYes: boolean, quote: Quote) {
  const { poolYes, poolNo } = derive(program, market.key)
  return instruction(program, 'b21c84df01bdbf5a', [
    signer(user), writable(market.key), writable(poolYes), writable(poolNo),
    writable(tokens.yes), writable(tokens.no), readonly(TOKEN_PROGRAM_ID),
  ], [Buffer.of(Number(buyYes)), uint64(quote.input), uint64(quote.out), uint64(quote.x), uint64(quote.y)])
}

export function settleIx(program: PublicKey, market: Market) {
  const { poolYes, poolNo } = derive(program, market.key)
  return instruction(program, 'af2ab957908366d4', [
    writable(market.key), readonly(market.source), writable(poolYes), writable(poolNo), readonly(TOKEN_PROGRAM_ID),
  ])
}

export function claimIx(program: PublicKey, market: Market, user: PublicKey, tokens: UserTokens, amount: bigint, pool = false) {
  if (market.outcome === 'Open') throw new Error('Market must settle before claiming')
  const { vault, yes, no, poolYes, poolNo } = derive(program, market.key)
  const winner = market.outcome === 'YES'
  return instruction(program, 'a1d7183b0eecf2dd', [
    signer(user), readonly(market.key), writable(vault), writable(winner ? yes : no),
    writable(pool ? (winner ? poolYes : poolNo) : (winner ? tokens.yes : tokens.no)),
    writable(tokens.usdc), readonly(TOKEN_PROGRAM_ID),
  ], [uint64(amount)])
}
