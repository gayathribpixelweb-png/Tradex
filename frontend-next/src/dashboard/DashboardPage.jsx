"use client"

import { useQuery } from '@tanstack/react-query'
import { ArrowDownLeft, ArrowUpRight, BarChart3, Landmark, WalletCards } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { marketApi, walletApi } from '../lib/services'
import { formatDecimal } from '../lib/format'
import Decimal from 'decimal.js'
import { EmptyState, ErrorState, Skeleton } from '../components/UI'

export default function DashboardPage() {
  const router = useRouter()
  const wallets = useQuery({ queryKey: ['wallets'], queryFn: async () => (await walletApi.list()).data.data.wallets })
  const pairs = useQuery({ queryKey: ['pairs'], queryFn: async () => (await marketApi.pairs()).data.data.pairs })

  const totalAvailable = wallets.data?.reduce(
    (sum, wallet) => sum.plus(wallet.availableBalance || 0),
    new Decimal(0),
  ) || new Decimal(0)
  const totalLocked = wallets.data?.reduce(
    (sum, wallet) => sum.plus(wallet.lockedBalance || 0),
    new Decimal(0),
  ) || new Decimal(0)

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">PORTFOLIO</span>
          <h1>Overview</h1>
        </div>
        <div className="heading-actions">
          <button className="button secondary" type="button" onClick={() => router.push('/deposit')}><ArrowDownLeft size={16} />Deposit</button>
          <button className="button primary" type="button" onClick={() => router.push('/withdrawal')}><ArrowUpRight size={16} />Withdraw</button>
        </div>
      </div>

      {wallets.isLoading ? <Skeleton rows={4} /> : wallets.isError ? <ErrorState message="Portfolio balances could not be loaded." /> : (
        <section className="metric-grid">
          <article className="metric-card featured">
            <span>Estimated portfolio</span>
            <strong>{formatDecimal(totalAvailable.plus(totalLocked).toFixed(), 8)}</strong>
            <small>Sum of available and locked balances</small>
          </article>
          <article className="metric-card">
            <div className="metric-icon green"><WalletCards size={18} /></div>
            <span>Available balance</span>
            <strong>{formatDecimal(totalAvailable.toFixed(), 8)}</strong>
          </article>
          <article className="metric-card">
            <div className="metric-icon yellow"><Landmark size={18} /></div>
            <span>Locked balance</span>
            <strong>{formatDecimal(totalLocked.toFixed(), 8)}</strong>
          </article>
          <article className="metric-card">
            <div className="metric-icon blue"><BarChart3 size={18} /></div>
            <span>Supported assets</span>
            <strong>{wallets.data?.length || 0}</strong>
          </article>
        </section>
      )}

      <section className="content-grid dashboard-grid">
        <article className="panel">
          <div className="panel-heading">
            <div><span className="eyebrow">ASSETS</span><h2>Wallet overview</h2></div>
            <button className="text-button" type="button" onClick={() => router.push('/wallet')}>View wallet</button>
          </div>
          {wallets.isLoading ? <Skeleton rows={3} /> : wallets.isError ? <ErrorState /> : wallets.data?.length ? (
            <div className="asset-table compact">
              {wallets.data.slice(0, 6).map((wallet) => (
                <button className="asset-row" type="button" key={wallet.id} onClick={() => router.push('/wallet')}>
                  <div className="asset-symbol">{wallet.symbol.slice(0, 2)}</div>
                  <div className="asset-name"><strong>{wallet.symbol}</strong><span>{wallet.name}</span></div>
                  <div className="asset-balances">
                    <strong>{formatDecimal(wallet.totalBalance, wallet.decimals)}</strong>
                    <span>{formatDecimal(wallet.availableBalance, wallet.decimals)} available</span>
                  </div>
                </button>
              ))}
            </div>
          ) : <EmptyState title="No wallets yet" detail="Assets appear after your account receives or reserves balances." />}
        </article>

        <article className="panel">
          <div className="panel-heading">
            <div><span className="eyebrow">MARKETS</span><h2>Trading pairs</h2></div>
            <button className="text-button" type="button" onClick={() => router.push('/markets')}>View markets</button>
          </div>
          {pairs.isLoading ? <Skeleton rows={4} /> : pairs.isError ? <ErrorState /> : pairs.data?.length ? (
            <div className="market-list">
              {pairs.data.slice(0, 6).map((pair) => (
                <button type="button" className="market-row" key={pair.id} onClick={() => router.push(`/trade/${encodeURIComponent(pair.symbol)}`)}>
                  <div><strong>{pair.baseSymbol}<span>/{pair.quoteSymbol}</span></strong><small>{pair.symbol}</small></div>
                  <div className="market-action">Trade <ChevronRightIcon /></div>
                </button>
              ))}
            </div>
          ) : <EmptyState title="No trading pairs" detail="Active pairs will appear here." />}
        </article>
      </section>
    </div>
  )
}

function ChevronRightIcon() {
  return <span aria-hidden="true">›</span>
}
