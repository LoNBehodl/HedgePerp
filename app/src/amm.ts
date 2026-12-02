import { gaussianLossQ32 } from './gaussianTable.ts'

export const U64_MAX = (1n << 64n) - 1n
export const Q32 = 1n << 32n
const STEPS = 256n
const LAST = BigInt(gaussianLossQ32.length - 1)
const MARGIN = 3279n

export type Pool = { x: bigint; y: bigint; liquidity: bigint }
export type Quote = { x: bigint; y: bigint; out: bigint; input: bigint; shares: bigint }

export function seedAmount(liquidity: bigint) {
  return (liquidity * BigInt(gaussianLossQ32[0]) + Q32 - 1n) / Q32
}

export function score({ x, y, liquidity: l }: Pool): readonly [bigint, bigint] {
  if (l <= 0n) throw new RangeError('Pool liquidity must be positive')
  const min = x <= y ? x : y
  const spread = x <= y ? y - x : x - y
  const scaled = spread * STEPS
  const node = scaled / l
  if (node >= LAST) return [min * Q32 - l, l]
  const index = Number(node)
  const a = BigInt(gaussianLossQ32[index])
  const b = BigInt(gaussianLossQ32[index + 1])
  const loss = l * a - (a - b) * (scaled % l)
  return [min * Q32 - loss, l * MARGIN]
}

export function solveSwap(pool: Pool, buyYes: boolean, input: bigint): Quote | null {
  const funded = (buyYes ? pool.y : pool.x) + input
  if (input <= 0n || funded > U64_MAX) return null
  const [before, margin] = score(pool)
  const required = before + margin > 0n ? before + margin : 0n
  const reserves = (out: bigint) => ({
    x: buyYes ? pool.x - out : funded,
    y: buyYes ? funded : pool.y - out,
    liquidity: pool.liquidity,
  })
  let lo = 0n
  let hi = buyYes ? pool.x : pool.y
  // At fixed funded reserve the score is monotone in the other coordinate.
  while (lo < hi) {
    const mid = lo + (hi - lo + 1n) / 2n
    if (score(reserves(mid))[0] >= required) lo = mid
    else hi = mid - 1n
  }
  if (lo === 0n || input + lo > U64_MAX) return null
  return { ...reserves(lo), input, out: lo, shares: input + lo }
}

export function hedgeQuote(pool: Pool, excess: bigint): Quote | null {
  if (excess <= 0n || excess >= pool.x) return null
  const limit = U64_MAX - pool.y
  let hi = excess
  let lo = 1n
  if (hi > limit) hi = limit
  while (hi < limit && (solveSwap(pool, true, hi)?.out ?? 0n) < excess) {
    hi = hi * 2n < limit ? hi * 2n : limit
  }
  if ((solveSwap(pool, true, hi)?.out ?? 0n) < excess) return null
  // A collateral buy mints input pairs before swapping the NO side.
  // If YES wins, net payoff after paying for those pairs is quote.out.
  while (lo < hi) {
    const mid = lo + (hi - lo) / 2n
    if ((solveSwap(pool, true, mid)?.out ?? 0n) >= excess) hi = mid
    else lo = mid + 1n
  }
  return solveSwap(pool, true, lo)
}

export function probabilityYes(pool: Pool) {
  const z = Number(pool.y - pool.x) / Number(pool.liquidity)
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const cdf = 1 - Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) *
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return z < 0 ? 1 - cdf : cdf
}

export function units(value: string) {
  const match = /^(\d+)(?:\.(\d{0,6}))?$/.exec(value.trim())
  if (!match) return null
  const amount = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))
  return amount <= U64_MAX ? amount : null
}

export function decimal(value: bigint, places = 6) {
  const signed = value < 0n
  const magnitude = signed ? -value : value
  const whole = (magnitude / 1_000_000n).toLocaleString('en-US')
  const frac = (magnitude % 1_000_000n).toString().padStart(6, '0').slice(0, places)
  return `${signed ? '-' : ''}${whole}${places > 0 ? '.' + frac : ''}`
}
