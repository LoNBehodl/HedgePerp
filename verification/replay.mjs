import { deepStrictEqual, ok } from 'node:assert/strict'

// 2 December 2026 BTC market, from the devnet deployment and its receipts.
const program = 'E3q82TTN589oo9mNDUFYg7rz3XQDpWFqPzFCEp6zKEvd'
const market = 'E2cKYm78hH4CfzNXmBBWUD3VtvLNYpvzQU77jbCB8NzQ'
const source = 'H4RRiXZPurnUkmpop4ePyXgFjdFEDSM6BTE3aQH3VB7K'
const vault = 'CBL5rjupztLKbPwpJLVXQA8BkVkfnDkrgmiGdFoAK8e'
const collateral = '65hHyc99K3K2qUsEf9gYaQdLMSqh9LpjVKALRqrw1AAc'
const yes = '5JForT6msxAwuh4HbivTAqv3rVGmxySajEmWE8yra6CS'
const no = 'BssE5WUvj7DAb3NsotGqSVFyvNQdtkpN8pwNEGSMwpoU'
const poolYes = '3GTz74mHv4XqBhqTPfSda64xWBoFyoGQDzoJac6Aez22'
const poolNo = 'H6ifnr15Qaom4vuNrHeLWfXRs6mMpmW55uDTN12AbxE1'
const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'

const signatures = {
  buy: '4hmFEU7ASwdKraoQgukPyeyzPqstQmFyfCyjqtU6zk5C1wNW8y4NwWNwEkUK6CHsoU7D532ZzDPBZqbMLTLJ4xJA',
  settle: '5fZUwqHXEX53heEKfoymTcatnedTxgNqQiTz5Wji9BHyzY4nJuWzJQaj1cNY54jksugYDwGmDWUk6QUPGe2uiRRw',
  win: '25QrHL9cYUzHfHhznVRvsvJuEtMKf9mnNN6gJviSVf834RkBVamhFQgY1Xvg9sE4R3ryGp3hXRzxg3ShStnHUkVK',
  lose: '326MCaZ1TV8KQBSTpdbo8TF8piYhN4NWgTZ4NVzNSdLJHzyxWHooNSzR2c1Uo6YQQC5H2c1qfCqZerQyZ7RBLNzE',
}
const expected = { premium: 5_000_000n, payout: 8_560_191n, delta: 52_585_000n, threshold: 0n }
const endpoint = process.env.HEDGEPERP_DEVNET_RPC ?? 'https://api.devnet.solana.com'
const finalized = { commitment: 'finalized' }

async function rpc(method, params = []) {
  let response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new Error(`${method}: could not reach devnet RPC`)
  }
  ok(response.ok, `${method}: HTTP ${response.status} from devnet RPC`)
  const { id, error, result } = await response.json()
  ok(id === 1 && !error, `${method}: invalid RPC response or RPC error ${error?.code ?? ''}`)
  ok(result != null, `${method}: no finalized record returned`)
  return result
}

function decodeBase58(value) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let number = 0n
  for (const character of value) {
    const digit = alphabet.indexOf(character)
    ok(digit >= 0, 'Invalid base58 in RPC response')
    number = number * 58n + BigInt(digit)
  }
  const bytes = []
  for (; number > 0n; number >>= 8n) bytes.push(Number(number & 255n))
  for (const character of value) {
    if (character !== '1') break
    bytes.push(0)
  }
  return Buffer.from(bytes.reverse())
}

async function receipt(step) {
  const signature = signatures[step]
  const { slot, meta, transaction } = await rpc('getTransaction', [
    signature, { ...finalized, encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 },
  ])
  deepStrictEqual(transaction.signatures[0], signature, `${step}: wrong signature`)
  ok(meta && Number.isSafeInteger(slot) && slot > 0, `${step}: missing receipt metadata`)
  const { instructions, accountKeys } = transaction.message
  const calls = instructions.flatMap((instruction, index) => instruction.programId === program
    ? [{ ...instruction, index, args: decodeBase58(instruction.data) }] : [])
  return { slot, meta, accountKeys, calls }
}

function checkCall(call, discriminator, accounts, length) {
  deepStrictEqual(call.args.subarray(0, 8).toString('hex'), discriminator, 'Wrong instruction')
  deepStrictEqual(call.accounts, accounts, 'Wrong instruction accounts')
  deepStrictEqual(call.args.length, length, 'Wrong instruction length')
}

function tokenActions({ meta }, call) {
  const inner = meta.innerInstructions?.find(({ index }) => index === call.index)?.instructions
  ok(inner?.length && inner.every((ix) => ix.programId === token && ix.parsed), 'Missing SPL Token actions')
  return inner.map(({ parsed }) => parsed)
}

function amount({ meta, accountKeys }, balances, account, mint, owner) {
  const index = accountKeys.findIndex(({ pubkey }) => pubkey === account)
  const row = meta[balances].find(({ accountIndex }) => accountIndex === index)
  ok(row && row.programId === token && row.mint === mint && row.owner === owner &&
    row.uiTokenAmount.decimals === 6 && /^[0-9]+$/.test(row.uiTokenAmount.amount), 'Missing or mismatched token balance')
  return BigInt(row.uiTokenAmount.amount)
}

function change(tx, account, mint, owner) {
  return amount(tx, 'postTokenBalances', account, mint, owner) - amount(tx, 'preTokenBalances', account, mint, owner)
}

function checkSigner(tx, key) {
  ok(tx.accountKeys.some(({ pubkey, signer }) => pubkey === key && signer), 'Missing trader signature')
}

function checkBuy(tx) {
  deepStrictEqual(tx.meta.err, null, 'Buy failed')
  deepStrictEqual(tx.calls.length, 2, 'Expected one mint and one swap')
  const [mint, swap] = tx.calls
  const [trader, , , , , payer, shares, otherShares] = mint.accounts
  checkCall(mint, '46de8294ea67893d', [trader, market, vault, yes, no, payer, shares, otherShares, token], 16)
  checkCall(swap, 'b21c84df01bdbf5a', [trader, market, poolYes, poolNo, shares, otherShares, token], 41)
  checkSigner(tx, trader)
  deepStrictEqual(swap.args[8], 1, 'Expected a YES swap')

  const premium = -change(tx, payer, collateral, trader)
  ok(premium > 0n, 'Missing premium')
  deepStrictEqual(change(tx, vault, collateral, market), premium, 'Wrong vault deposit')
  deepStrictEqual(mint.args.readBigUInt64LE(8), premium, 'Wrong mint amount')
  deepStrictEqual(swap.args.readBigUInt64LE(9), premium, 'Wrong NO swap amount')
  deepStrictEqual(tokenActions(tx, mint), [
    { type: 'transfer', info: { source: payer, destination: vault, authority: trader, amount: String(premium) } },
    ...[[shares, yes], [otherShares, no]].map(([account, mint]) => ({
      type: 'mintTo', info: { account, mint, mintAuthority: market, amount: String(premium) },
    })),
  ], 'Wrong mint token actions')
  const extraYes = -change(tx, poolYes, yes, market)
  ok(extraYes > 0n && extraYes >= swap.args.readBigUInt64LE(17), 'Missing YES swap output')
  deepStrictEqual(tokenActions(tx, swap), [
    { type: 'transfer', info: { source: otherShares, destination: poolNo, authority: trader, amount: String(premium) } },
    { type: 'transfer', info: { source: poolYes, destination: shares, authority: market, amount: String(extraYes) } },
  ], 'Wrong swap token actions')
  const total = premium + extraYes
  deepStrictEqual(amount(tx, 'postTokenBalances', shares, yes, trader), total, 'Wrong acquired YES balance')
  deepStrictEqual(amount(tx, 'postTokenBalances', otherShares, no, trader), 0n, 'NO shares remained after buy')
  return { trader, payer, shares, premium, total }
}

function checkSettlement(tx, account, boughtAt) {
  deepStrictEqual(tx.meta.err, null, 'Settlement failed')
  deepStrictEqual(tx.calls.length, 1, 'Expected one settlement call')
  const [settle] = tx.calls
  checkCall(settle, 'af2ab957908366d4', [market, source, poolYes, poolNo, token], 8)
  ok(!tx.accountKeys.some(({ pubkey, signer }) => signer && settle.accounts.includes(pubkey)),
    'Unexpected settlement instruction signer')
  ok(account?.owner === program && account.data[1] === 'base64', 'Missing or wrong market account')
  const data = Buffer.from(account.data[0], 'base64')
  // Market layout matches decodeMarket in app/src/protocol.ts.
  ok(data.length === 194 && data.subarray(0, 8).toString('hex') === 'dbbed53700e3c69a', 'Wrong market layout')
  deepStrictEqual(data.subarray(8, 40), decodeBase58(source), 'Wrong Percolator source')
  const u64 = (offset) => data.readBigUInt64LE(offset)
  const endSlot = u64(128)
  const oracleSlot = u64(185)
  ok(u64(120) <= boughtAt && boughtAt < endSlot && endSlot <= oracleSlot && oracleSlot <= tx.slot,
    'Buy or settlement fell outside the recorded slot bounds')
  const delta = u64(177) - u64(104)
  const threshold = BigInt.asIntN(128, (u64(144) << 64n) | u64(136))
  ok(data[176] === 1 && delta >= threshold, 'Recorded index change did not settle YES')
  return { delta, threshold }
}

function checkWinningClaim(tx, { trader, payer, shares, total }) {
  deepStrictEqual(tx.meta.err, null, 'Winning claim failed')
  deepStrictEqual(tx.calls.length, 1, 'Expected one winning claim')
  const [claim] = tx.calls
  checkCall(claim, 'a1d7183b0eecf2dd', [trader, market, vault, yes, shares, payer, token], 16)
  checkSigner(tx, trader)
  const payout = change(tx, payer, collateral, trader)
  deepStrictEqual(payout, total, 'Payout did not cover the purchased shares at 1:1')
  deepStrictEqual(claim.args.readBigUInt64LE(8), payout, 'Wrong claim amount')
  deepStrictEqual(change(tx, shares, yes, trader), -payout, 'Winning shares were not burned')
  deepStrictEqual(change(tx, vault, collateral, market), -payout, 'Wrong vault payout')
  deepStrictEqual(tokenActions(tx, claim), [
    { type: 'burn', info: { account: shares, mint: yes, authority: trader, amount: String(payout) } },
    { type: 'transfer', info: { source: vault, destination: payer, authority: market, amount: String(payout) } },
  ], 'Wrong claim token actions')
  return payout
}

function checkLosingClaim(tx) {
  deepStrictEqual(tx.calls.length, 1, 'Expected one losing claim')
  const [claim] = tx.calls
  const [trader, , , , shares, payer] = claim.accounts
  checkCall(claim, 'a1d7183b0eecf2dd', [trader, market, vault, no, shares, payer, token], 16)
  checkSigner(tx, trader)
  const claimed = claim.args.readBigUInt64LE(8)
  ok(claimed > 0n && amount(tx, 'preTokenBalances', shares, no, trader) >= claimed, 'Missing losing shares')
  // Anchor error 6014 is LosingSide in programs/hedgeperp/src/lib.rs.
  deepStrictEqual(tx.meta.err, { InstructionError: [claim.index, { Custom: 6014 }] }, 'Wrong rejection')
  deepStrictEqual(change(tx, shares, no, trader), 0n, 'Losing shares changed')
  deepStrictEqual(change(tx, vault, collateral, market), 0n, 'Vault paid the losing claim')
  deepStrictEqual(change(tx, payer, collateral, trader), 0n, 'Losing claimant received collateral')
}

const units = (amount) => `${amount / 1_000_000n}.${String(amount % 1_000_000n).padStart(6, '0')}`
const explorer = (type, key) => `https://explorer.solana.com/${type}/${key}?cluster=devnet`

async function main() {
  deepStrictEqual(await rpc('getGenesisHash'), 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', 'RPC is not Solana devnet')
  const buy = await receipt('buy')
  const position = checkBuy(buy)
  const settle = await receipt('settle')
  const { value: account } = await rpc('getAccountInfo', [market, { ...finalized, encoding: 'base64' }])
  const { delta, threshold } = checkSettlement(settle, account, buy.slot)
  const win = await receipt('win')
  const payout = checkWinningClaim(win, position)
  const lose = await receipt('lose')
  checkLosingClaim(lose)
  ok(settle.slot < win.slot && settle.slot < lose.slot, 'A claim preceded settlement')
  deepStrictEqual({ premium: position.premium, payout, delta, threshold }, expected, 'Evidence values differ from the documented trade')

  console.log('HedgePerp | Completed BTC index trade on Solana devnet (read-only replay)')
  console.log(`Market  ${explorer('address', market)}`)
  console.log(`1. Buy | ${units(position.premium)} test collateral paid for ${units(position.total)} YES shares\n   ${explorer('tx', signatures.buy)}`)
  console.log(`2. Settle | YES. Recorded index change ${delta >= 0n ? '+' : ''}${delta} met threshold ${threshold}\n   ${explorer('tx', signatures.settle)}`)
  console.log(`3. Winning claim | ${units(payout)} shares burned for ${units(payout)} test collateral\n   ${explorer('tx', signatures.win)}`)
  console.log(`4. Losing claim | Rejected with LosingSide (6014). Payout 0\n   ${explorer('tx', signatures.lose)}`)
  console.log('PASS: 4 finalized transaction cases, 1 settled market account, 1 devnet identity check.')
}

main().catch((error) => {
  console.error(`Replay failed: ${error.message}`)
  process.exitCode = 1
})
