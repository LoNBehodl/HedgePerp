import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import { decimal, hedgeQuote, probabilityYes, score, seedAmount, solveSwap, U64_MAX, units } from './amm.ts'
import { decodeSource, MAINNET_SOURCE_OWNER } from './protocol.ts'

const liquidity = 1_000_000_000n
const reserve = seedAmount(liquidity)
const pool = { x: reserve, y: reserve, liquidity }

test('collateral buys conserve reserves and enforce the Q32 gate down to one base unit', () => {
  const quote = solveSwap(pool, true, 10_000_000n)
  assert(quote)
  const [before, margin] = score(pool)
  assert.equal(quote.y, pool.y + quote.input)
  assert.equal(quote.x + quote.out, pool.x)
  assert.equal(quote.shares, quote.input + quote.out)
  assert(score({ ...pool, ...quote })[0] >= before + margin)
  assert(score({ ...pool, x: quote.x - 1n, y: quote.y })[0] < before + margin)
  assert(Math.abs(probabilityYes(pool) - 0.5) < 0.00000001)
  assert(solveSwap({ ...pool, ...quote }, false, quote.out)!.out < quote.input)
  assert.equal(solveSwap(pool, true, U64_MAX), null)
})

test('hedge buys the lowest collateral amount that meets the YES-scenario net payout', () => {
  const excess = 1_000_000n
  const quote = hedgeQuote(pool, excess)
  assert(quote)
  assert(quote.shares - quote.input >= excess)
  assert((solveSwap(pool, true, quote.input - 1n)?.out ?? 0n) < excess)
  assert.equal(hedgeQuote(pool, pool.x), null)
  assert.equal(hedgeQuote(pool, 0n), null)
  assert.equal(units('2.015001'), 2_015_001n)
  assert.equal(units('2.0150001'), null)
  assert.equal(decimal(2_015_001n), '2.015001')
})

test('pinned mainnet snapshot decodes with the same offsets as the settlement program', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/mainnet-btc-r4.json', import.meta.url), 'utf8'))
  assert.equal(fixture.account.owner, MAINNET_SOURCE_OWNER.toBase58())
  const bytes = Buffer.from(fixture.account.data[0], 'base64')
  const decoded = decodeSource(bytes)
  assert.equal(decoded.id, 1n)
  assert.equal(decoded.oracleSlot, bytes.readBigUInt64LE(120))
  assert.equal(decoded.kLong, bytes.readBigUInt64LE(304) - (1n << 62n))
  assert.throws(() => decodeSource(bytes.subarray(0, 415)))
})
