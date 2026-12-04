import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import type { WalletName } from '@solana/wallet-adapter-base'
import { Connection, PublicKey, Transaction } from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, unpackAccount } from '@solana/spl-token'
import type { TransactionInstruction } from '@solana/web3.js'
import { decimal, hedgeQuote, probabilityYes, solveSwap, units } from './amm.ts'
import type { Quote } from './amm.ts'
import {
  claimIx, completeSetIx, decodeMarket, decodeSource, derive, DEVNET_GENESIS, DEVNET_SOURCE_OWNER,
  DEVNET_USDC, MAINNET_SOURCE_OWNER, MARKETS, MARKET_SIZE, PROGRAM_ID, settleIx, swapIx,
} from './protocol.ts'
import type { Market } from './protocol.ts'
import proofSource from '../../lean/HedgePerpSolvency.lean?raw'
import proofOutput from '../../lean/build-evidence.txt?raw'

const program = import.meta.env.VITE_HEDGEPERP_PROGRAM_ID ? new PublicKey(import.meta.env.VITE_HEDGEPERP_PROGRAM_ID) : PROGRAM_ID
const mainnet = new Connection(import.meta.env.VITE_MAINNET_RPC_URL || 'https://solana-rpc.publicnode.com', {
  commitment: 'confirmed', disableRetryOnRateLimit: true,
})
type Funding = ReturnType<typeof decodeSource>
type Symbol = typeof MARKETS[number]['symbol']
type Action = 'buy' | 'mint' | 'redeem' | 'settle' | 'claim' | 'pool'
type Sample = { slot: bigint; rate: number }

const asError = (err: unknown) => err instanceof Error ? err.message : 'Wallet or RPC request failed'
const short = (key: PublicKey) => {
  const value = key.toBase58()
  return `${value.slice(0, 5)}…${value.slice(-4)}`
}
const rateText = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`

function WalletButtons() {
  const { publicKey, wallet, wallets, select, connect, disconnect, connecting } = useWallet()
  const [requested, setRequested] = useState<WalletName | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!requested || wallet?.adapter.name !== requested) return
    setRequested(null)
    void connect().catch((err: unknown) => setError(asError(err)))
  }, [connect, requested, wallet])
  if (publicKey) return <button className="button ghost wallet" onClick={() => void disconnect().catch((err: unknown) => setError(asError(err)))} title="Disconnect wallet">
    <i className="dot" />{short(publicKey)} <span className="wallet-label">Disconnect</span>
  </button>
  return <div className="wallets">
    {wallets.filter(({ adapter }) => ['Phantom', 'Solflare'].includes(adapter.name)).map(({ adapter }) =>
      <button key={adapter.name} className="button ghost wallet" disabled={connecting || requested !== null}
        onClick={() => { setError(''); setRequested(adapter.name); select(adapter.name) }}>
        <img src={adapter.icon} width="17" height="17" alt="" />{adapter.name}
      </button>,
    )}
    {error && <span className="wallet-error" role="alert">{error}</span>}
  </div>
}

function Sparkline({ samples }: { samples: Sample[] }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    function render() {
      if (!element) return
      const { width, height } = element.getBoundingClientRect()
      const pixelRatio = window.devicePixelRatio || 1
      element.width = Math.round(width * pixelRatio)
      element.height = Math.round(height * pixelRatio)
      const context = element.getContext('2d')
      if (!context || width < 24) return
      context.scale(pixelRatio, pixelRatio)
      context.strokeStyle = '#283b3c'
      for (let y = 12; y < height; y += 16) {
        context.beginPath()
        context.moveTo(0, y)
        context.lineTo(width, y)
        context.stroke()
      }
      if (!samples.length) return
      const values = samples.map(({ rate }) => rate)
      const min = Math.min(...values)
      const range = Math.max(0.01, Math.max(...values) - min)
      const points = values.map((rate, index) => ({
        x: values.length === 1 ? width - 5 : 6 + (width - 12) * index / (values.length - 1),
        y: height - 12 - (height - 24) * (rate - min) / range,
      }))
      context.beginPath()
      for (const [index, point] of points.entries()) {
        if (index === 0) context.moveTo(point.x, point.y)
        else context.lineTo(point.x, point.y)
      }
      context.strokeStyle = '#65e2ae'
      context.lineWidth = 2
      context.stroke()
      const last = points[points.length - 1]
      context.beginPath()
      context.arc(last.x, last.y, 3.5, 0, Math.PI * 2)
      context.fillStyle = '#65e2ae'
      context.fill()
    }
    const observer = new ResizeObserver(render)
    observer.observe(element)
    render()
    return () => observer.disconnect()
  }, [samples])
  return <canvas ref={canvas} aria-label="Recent annualized funding observations" role="img" />
}

const proofs = [
  ['solvency_preserved', 'Winning shares stay fully collateralized.'],
  ['swap_no_free_lunch', 'A swap cycle cannot extract pool tokens.'],
  ['funding_delta_sound', 'The signed index delta fits in i128.'],
  ['settle_unique_terminal', 'Settlement fixes the recorded outcome.'],
]

function ProofPanel() {
  const [selected, setSelected] = useState<string | null>(null)
  const verified = __HEDGEPERP_PROOFS_CURRENT__ && proofs.every(([name]) => proofOutput.includes(`'HedgePerp.${name}' depends on axioms:`))
    && proofOutput.includes('Build completed successfully')
  const proofLines = proofSource.split('\n')
  const line = selected ? proofLines.findIndex((text) => text.startsWith(`theorem ${selected}`)) : -1
  const sourceUrl = useMemo(() => URL.createObjectURL(new Blob([proofSource], { type: 'text/plain' })), [])
  useEffect(() => () => URL.revokeObjectURL(sourceUrl), [sourceUrl])
  return <section className="panel proof" id="proofs">
    <div className="section-line"><div><p className="eyebrow">LEAN 4</p><h2>Machine-checked guarantees</h2></div>
      <span className="pill"><i className={verified ? 'dot' : 'dot neutral'} />{verified ? 'Verified · 0 sorrys' : 'Build evidence pending'}</span>
    </div>
    <div className="proof-grid">{proofs.map(([name, description]) =>
      <button key={name} className={selected === name ? 'proof-tile active' : 'proof-tile'}
        aria-pressed={selected === name} onClick={() => setSelected(selected === name ? null : name)}>
        <code>{name}</code><span>{description}</span>
      </button>,
    )}</div>
    {selected && line >= 0 && <div className="proof-code">
      <a href={sourceUrl} download="HedgePerpSolvency.lean">Lean proof source · line {line + 1}</a>
      <pre>{proofLines.slice(line, proofLines.findIndex((text, i) => i > line && text === '')).join('\n')}</pre>
    </div>}
  </section>
}

export function App() {
  const { connection } = useConnection()
  const { publicKey, sendTransaction } = useWallet()
  const [symbol, setSymbol] = useState<Symbol>('BTC')
  const [funding, setFunding] = useState<Partial<Record<Symbol, Funding>>>({})
  const [series, setSeries] = useState<Partial<Record<Symbol, Sample[]>>>({})
  const [sourceError, setSourceError] = useState('')
  const [markets, setMarkets] = useState<Market[]>([])
  const [marketKey, setMarketKey] = useState(import.meta.env.VITE_HEDGEPERP_MARKET || '')
  const [loaded, setLoaded] = useState(false)
  const [devnetError, setDevnetError] = useState('')
  const [chainSlot, setChainSlot] = useState(0n)
  const [observed, setObserved] = useState<{ key: string; funding: Funding } | null>(null)
  const [side, setSide] = useState(true)
  const [amount, setAmount] = useState('10')
  const [notional, setNotional] = useState('10000')
  const [cap, setCap] = useState('2')
  const [exposureRate, setExposureRate] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [signature, setSignature] = useState('')
  const inflight = useRef(false)
  const active = markets.find((market) => market.key.toBase58() === marketKey) ?? markets[0]
  const marketFunding = observed?.key === active?.key.toBase58() ? observed?.funding : undefined
  const oracleSlot = marketFunding?.oracleSlot ?? 0n
  const hedgeMatchesMarket = marketFunding?.id === MARKETS.find((entry) => entry.symbol === symbol)?.marketId

  useEffect(() => {
    let cancelled = false
    let clusterConfirmed = false
    const refresh = async () => {
      try {
        if (!clusterConfirmed) {
          if (await mainnet.getGenesisHash() !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') {
            throw new Error('The funding RPC must point to Solana mainnet.')
          }
          clusterConfirmed = true
        }
        const snapshots = await mainnet.getMultipleAccountsInfo(MARKETS.map(({ key }) => key))
        const values = MARKETS.map(({ marketId, symbol: name }, i) => {
          const info = snapshots[i]
          if (!info?.owner.equals(MAINNET_SOURCE_OWNER)) throw new Error('RPC returned an unexpected Percolator owner')
          const data = decodeSource(info.data)
          if (data.id !== marketId) throw new Error('RPC returned an unexpected market ID')
          return [name, data] as const
        })
        if (cancelled) return
        setFunding(Object.fromEntries(values))
        setSourceError('')
        setSeries((prev) => Object.fromEntries(values.map(([name, data]) => {
          const existing = prev[name] ?? []
          return [name, data.rate8hE6 === null || existing.at(-1)?.slot === data.oracleSlot ? existing :
            [...existing.slice(-29), { slot: data.oracleSlot, rate: Number(data.rate8hE6) * 1095 / 10000 }]]
        })))
      } catch {
        if (!cancelled) setSourceError('Funding RPC unavailable. Retrying in 15 seconds.')
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])

  const reload = useCallback(async () => {
    try {
      if (await connection.getGenesisHash() !== DEVNET_GENESIS) throw new Error('The trading RPC must point to Solana devnet.')
      const [slot, accounts] = await Promise.all([
        connection.getSlot('confirmed'),
        connection.getProgramAccounts(program, { commitment: 'confirmed', filters: [{ dataSize: MARKET_SIZE }] }),
      ])
      const decoded = accounts.map(({ pubkey, account }) => decodeMarket(pubkey, account.data, program))
        .sort((a, b) => a.startSlot > b.startSlot ? -1 : a.startSlot < b.startSlot ? 1 : 0)
      setMarkets(decoded)
      setChainSlot(BigInt(slot))
      const market = decoded.find(({ key }) => key.toBase58() === marketKey) ?? decoded[0]
      if (market) {
        const account = await connection.getAccountInfo(market.source)
        setObserved(account?.owner.equals(DEVNET_SOURCE_OWNER) ?
          { key: market.key.toBase58(), funding: decodeSource(account.data) } : null)
      }
      setDevnetError('')
    } catch (err) {
      setDevnetError(asError(err))
    } finally {
      setLoaded(true)
    }
  }, [connection, marketKey])

  useEffect(() => {
    void reload()
    const timer = window.setInterval(() => void reload(), 10_000)
    return () => window.clearInterval(timer)
  }, [reload])

  const collateral = units(amount)
  const quote = useMemo(() => active && collateral ? solveSwap(active, side, collateral) : null, [active, collateral, side])
  const open = !devnetError && active && active.outcome === 'Open' && chainSlot < active.endSlot
  const ready = !devnetError && active && active.outcome === 'Open' && chainSlot >= active.endSlot && oracleSlot >= active.endSlot
  const live = funding[symbol]
  // Inputs are USDC and percent. The projected payment rounds up to a micro-USDC.
  const projectedRate = exposureRate === '' ? (live?.rate8hE6 != null ? live.rate8hE6 * 300n : null) : units(exposureRate)
  const size = units(notional)
  const fundingCap = units(cap)
  const projected = projectedRate === null || size === null ? null :
    (size * (projectedRate > 0n ? projectedRate : 0n) + 99_999_999n) / 100_000_000n
  const excess = projected !== null && fundingCap !== null ? (projected > fundingCap ? projected - fundingCap : 0n) : null
  const hedge = useMemo(() => active && hedgeMatchesMarket && excess ? hedgeQuote(active, excess) : null, [active, hedgeMatchesMarket, excess])
  const yesProb = active ? probabilityYes(active) : null

  async function trade(action: Action, tradeQuote?: Quote, buyYes = side) {
    if (inflight.current || !publicKey || !active) return
    inflight.current = true
    setPending(true)
    setNotice('')
    setSignature('')
    try {
      if (await connection.getGenesisHash() !== DEVNET_GENESIS) throw new Error('Devnet transaction required')
      const transaction = new Transaction()
      if (action === 'settle') {
        transaction.add(settleIx(program, active))
      } else {
        const pdas = derive(program, active.key)
        const tokens = {
          usdc: getAssociatedTokenAddressSync(DEVNET_USDC, publicKey),
          yes: getAssociatedTokenAddressSync(pdas.yes, publicKey),
          no: getAssociatedTokenAddressSync(pdas.no, publicKey),
        }
        const ata = (address: PublicKey, mint: PublicKey): TransactionInstruction =>
          createAssociatedTokenAccountIdempotentInstruction(publicKey, address, publicKey, mint)
        if (action === 'buy' || action === 'mint') {
          if (!await connection.getAccountInfo(tokens.usdc)) throw new Error('Fund your wallet with devnet USDC first.')
          transaction.add(ata(tokens.yes, pdas.yes), ata(tokens.no, pdas.no))
          const input = action === 'buy' ? tradeQuote?.input : collateral
          if (!input) throw new Error('Enter a positive amount and obtain a pool quote.')
          transaction.add(completeSetIx(program, active, publicKey, tokens, input, true))
          if (action === 'buy' && tradeQuote) transaction.add(swapIx(program, active, publicKey, tokens, buyYes, tradeQuote))
        } else {
          transaction.add(ata(tokens.usdc, DEVNET_USDC))
          if (action === 'redeem') {
            if (!collateral) throw new Error('Enter the number of pairs to redeem.')
            transaction.add(completeSetIx(program, active, publicKey, tokens, collateral, false))
          } else {
            const balanceAccount = active.outcome === 'YES'
              ? (action === 'pool' ? pdas.poolYes : tokens.yes)
              : (action === 'pool' ? pdas.poolNo : tokens.no)
            const accountInfo = await connection.getAccountInfo(balanceAccount)
            const winning = accountInfo ? unpackAccount(balanceAccount, accountInfo).amount : 0n
            if (winning === 0n) throw new Error('No winning shares to claim.')
            transaction.add(claimIx(program, active, publicKey, tokens, winning, action === 'pool'))
          }
        }
      }
      const block = await connection.getLatestBlockhash('confirmed')
      transaction.recentBlockhash = block.blockhash
      transaction.feePayer = publicKey
      const txid = await sendTransaction(transaction, connection, { preflightCommitment: 'confirmed' })
      setSignature(txid)
      const confirmed = await connection.confirmTransaction({ ...block, signature: txid }, 'confirmed')
      if (confirmed.value.err) throw new Error(`Transaction failed: ${JSON.stringify(confirmed.value.err)}`)
      setNotice('Transaction confirmed.')
      await reload()
    } catch (err) {
      setNotice(asError(err))
    } finally {
      inflight.current = false
      setPending(false)
    }
  }

  return <>
    <header className="top"><div className="shell top-inner">
      <a className="brand" href="#" aria-label="HedgePerp home"><span className="mark" aria-hidden="true">≋</span>Hedge<span>Perp</span></a>
      <nav aria-label="Main navigation"><a href="#funding">Funding</a><a href="#trade">Trade</a><a href="#proofs">Proofs</a></nav>
      <WalletButtons />
    </div></header>
    <main className="shell">
      <section className="intro">
        <p className="eyebrow"><i className="dot" /> Percolator index markets</p>
        <h1>Trade the long index.</h1>
        <p>Read funding on mainnet. Trade binary Percolator index markets on Solana devnet.</p>
      </section>

      <section id="funding" className="panel funding">
        <div className="section-line"><div><p className="eyebrow">MAINNET · PERCOLATOR-LEAN</p><h2>Live funding</h2></div>
          <div className="segments" aria-label="Funding market">{MARKETS.map(({ symbol: name }) =>
            <button type="button" aria-pressed={symbol === name} key={name} onClick={() => setSymbol(name)}>{name}/USD</button>,
          )}</div>
        </div>
        {sourceError && <p className="notice" role="status">{sourceError}</p>}
        <div className="funding-body">
          <div className="rate"><span className="metric-label">Implied annualized funding</span>
            <strong>{live?.rate8hE6 == null ? '—' : rateText(Number(live.rate8hE6) * 1095 / 10000)}</strong>
            <span className="muted">{live ? `Source slot ${live.oracleSlot.toLocaleString('en-US')}` : 'Waiting for account data'}</span>
          </div>
          <div className="chart"><Sparkline samples={series[symbol] ?? []} /></div>
          <dl className="funding-data">
            <div><dt>Mark price</dt><dd>{live ? `$${decimal(live.markPrice, 2)}` : '—'}</dd></div>
            <div><dt>Long index <code>kLong</code></dt><dd>{live ? decimal(live.kLong) : '—'}</dd></div>
            <div><dt>Premium EWMA</dt><dd>{live ? `${(Number(live.premiumE6) / 100).toFixed(2)} bps` : '—'}</dd></div>
          </dl>
        </div>
      </section>

      <div className="workspace">
        <section id="trade" className="panel">
          <div className="section-line"><div><p className="eyebrow">DEVNET · PM-AMM</p><h2>Trade outcomes</h2></div>
            <span className="pill">{active?.outcome === 'Open' ? (open ? 'Trading open' : 'Awaiting settlement') : active?.outcome ? `${active.outcome} won` : 'Devnet'}</span>
          </div>
          {devnetError && <p className="notice" role="status">{devnetError}</p>}
          {active ? <>
            <label className="input-label">Market
              <select value={active.key.toBase58()} onChange={(e) => setMarketKey(e.target.value)}>
                {markets.map((m) => <option key={m.key.toBase58()} value={m.key.toBase58()}>
                  {short(m.key)} · Δk ≥ {m.threshold.toLocaleString('en-US')} · {m.outcome}
                </option>)}
              </select>
            </label>
            <p className="fine">End slot {active.endSlot.toLocaleString('en-US')} · Source slot {oracleSlot.toLocaleString('en-US')}</p>
            <div className="odds">
              <span>YES <b>{yesProb === null ? '—' : `${(yesProb * 100).toFixed(1)}%`}</b></span>
              <span>NO <b>{yesProb === null ? '—' : `${((1 - yesProb) * 100).toFixed(1)}%`}</b></span>
            </div>
            <div className="odds-bar" aria-hidden="true"><div style={{ width: `${(yesProb ?? 0) * 100}%` }} /></div>
          </> : <div className="empty"><strong>{loaded ? 'No devnet market loaded' : 'Loading devnet markets'}</strong>
            <p>{loaded ? 'Seed a market to enable trades.' : 'Looking up HedgePerp accounts.'}</p>
          </div>}

          <div className="trade-inputs">
            <label className="input-label">Amount <input value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value)} /></label>
            <div className="segments outcome-select" aria-label="Outcome">{[true, false].map((yes) =>
              <button type="button" key={String(yes)} aria-pressed={side === yes} onClick={() => setSide(yes)}>{yes ? 'YES' : 'NO'}</button>,
            )}</div>
          </div>
          <div className="quote-line"><span>Estimated shares</span><strong>{quote && open ? decimal(quote.shares) : '—'}</strong></div>
          <button className="button primary wide" disabled={!publicKey || !open || !quote || pending}
            onClick={() => { if (quote) void trade('buy', quote) }}>Buy {side ? 'YES' : 'NO'}</button>
          <div className="actions">
            <button className="button ghost" disabled={!publicKey || !open || !collateral || pending} onClick={() => void trade('mint')}>Mint complete set</button>
            <button className="button ghost" disabled={!publicKey || !active || !collateral || pending} onClick={() => void trade('redeem')}>Redeem pairs</button>
            <button className="button ghost" disabled={!publicKey || !ready || pending} onClick={() => void trade('settle')}>Permissionless settle</button>
            <button className="button ghost" disabled={!publicKey || !active || active.outcome === 'Open' || pending} onClick={() => void trade('claim')}>Claim winnings</button>
            {active && publicKey?.equals(active.creator) && active.outcome !== 'Open' &&
              <button className="button ghost" disabled={pending} onClick={() => void trade('pool')}>Claim pool proceeds</button>}
          </div>
        </section>

        <section className="panel hedge">
          <div className="section-line"><div><p className="eyebrow">24-HOUR SCENARIO</p><h2>Funding hedge</h2></div><span className="pill">Long {symbol}</span></div>
          <div className="hedge-inputs">
            <label className="input-label">Position notional, USDC
              <input value={notional} onChange={(e) => setNotional(e.target.value)} inputMode="decimal" />
            </label>
            <label className="input-label">Target cost cap, USDC
              <input value={cap} onChange={(e) => setCap(e.target.value)} inputMode="decimal" />
            </label>
          </div>
          <label className="input-label">Assumed 24h funding, %
            <input value={exposureRate} onChange={(e) => setExposureRate(e.target.value)} inputMode="decimal"
              placeholder={live?.rate8hE6 == null ? 'Enter a positive rate' : (Number(live.rate8hE6) * 3 / 10000).toFixed(4)} />
          </label>
          <dl className="hedge-data">
            <div><dt>Projected funding cost</dt><dd>{projected === null ? '—' : `$${decimal(projected, 2)}`}</dd></div>
            <div><dt>YES shares to buy</dt><dd>{hedge ? decimal(hedge.shares) : excess === 0n ? '0' : '—'}</dd></div>
            <div><dt>Trade cost</dt><dd>{hedge ? `$${decimal(hedge.input)}` : '—'}</dd></div>
            <div><dt>Net funding cost if YES wins</dt><dd>{hedge && projected !== null ? `$${decimal(projected - hedge.out, 2)}` : '—'}</dd></div>
            <div><dt>Net funding cost if NO wins</dt><dd>{hedge && projected !== null ? `$${decimal(projected + hedge.input, 2)}` : '—'}</dd></div>
          </dl>
          <button className="button primary wide" disabled={!publicKey || !open || !hedge || pending}
            onClick={() => { if (hedge) void trade('buy', hedge, true) }}>Buy YES hedge</button>
          {active && marketFunding && !hedgeMatchesMarket &&
            <p className="fine">Select a devnet market for {symbol} to buy this hedge.</p>}
          <p className="fine">The cap applies to this scenario if YES wins. The settlement index also moves with the mark price, and long funding payments decrease it.</p>
        </section>
        {(pending || notice || signature) && <div className="transaction" role="status">
          {pending ? 'Transaction in progress. Approve it in your wallet.' : notice}
          {signature && <a href={`https://explorer.solana.com/tx/${signature}?cluster=devnet`} target="_blank" rel="noreferrer">Solana Explorer</a>}
        </div>}
      </div>
      <ProofPanel />
      <footer>HedgePerp <span>Solana · Devnet trading</span></footer>
    </main>
  </>
}
