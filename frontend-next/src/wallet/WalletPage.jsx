"use client"

import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { io } from 'socket.io-client'
import { walletApi } from '../lib/services'
import { getAccessToken } from '../lib/api'
import { formatDecimal, formatDate } from '../lib/format'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'
import { subscribeToWalletUpdates } from '../lib/walletUpdates'

export default function WalletPage() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const wallets = useQuery({ queryKey: ['wallets'], queryFn: async () => (await walletApi.list()).data.data.wallets })

  useEffect(() => {
    const socket = io(process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3000', {
      auth: { token: getAccessToken() },
      transports: ['websocket'],
    })
    const unsubscribeWalletUpdates = subscribeToWalletUpdates(socket, queryClient)
    socket.on('connect_error', () => socket.disconnect())

    return () => {
      unsubscribeWalletUpdates()
      socket.disconnect()
    }
  }, [queryClient])

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">FUNDS</span><h1>Wallet</h1></div>
        <div className="heading-actions">
          <button className="button secondary" type="button" onClick={() => router.push('/deposit')}><ArrowDownLeft size={16} />Deposit</button>
          <button className="button primary" type="button" onClick={() => router.push('/withdrawal')}><ArrowUpRight size={16} />Withdraw</button>
        </div>
      </div>

      <section className="panel">
        <div className="panel-heading">
          <div><span className="eyebrow">ASSETS</span><h2>Your balances</h2></div>
        </div>
        {wallets.isLoading ? <Skeleton rows={5} /> : wallets.isError ? <ErrorState /> : wallets.data?.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Asset</th><th>Available</th><th>Locked</th><th>Total</th><th>Updated</th></tr></thead>
              <tbody>
                {wallets.data.map((wallet) => (
                  <tr key={wallet.id}>
                    <td><div className="table-asset"><div className="asset-symbol small">{wallet.symbol.slice(0, 2)}</div><strong>{wallet.symbol}</strong></div></td>
                    <td className="positive-text">{formatDecimal(wallet.availableBalance, wallet.decimals)}</td>
                    <td>{formatDecimal(wallet.lockedBalance, wallet.decimals)}</td>
                    <td><strong>{formatDecimal(wallet.totalBalance, wallet.decimals)}</strong></td>
                    <td>{formatDate(wallet.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState title="No wallets" detail="A wallet is created when an asset is used by the exchange." />}
      </section>

      {wallets.data?.map((wallet) => (
        <WalletTransactions key={wallet.id} wallet={wallet} />
      ))}
    </div>
  )
}

function WalletTransactions({ wallet }) {
  const query = useQuery({
    queryKey: ['wallet-transactions', wallet.id],
    queryFn: async () => (await walletApi.transactions(wallet.id, { limit: 10 })).data.data.transactions,
  })

  return (
    <section className="panel">
      <div className="panel-heading">
        <div><span className="eyebrow">{wallet.symbol}</span><h2>Ledger history</h2></div>
      </div>
      {query.isLoading ? <Skeleton rows={3} /> : query.isError ? <ErrorState /> : query.data?.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Entry</th><th>Amount</th><th>Balance after</th><th>Date</th></tr></thead>
            <tbody>
              {query.data.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.type}</td>
                  <td><StatusBadge status={entry.entryType} /></td>
                  <td className={entry.entryType === 'CREDIT' ? 'positive-text' : 'negative-text'}>{entry.entryType === 'CREDIT' ? '+' : '-'}{formatDecimal(entry.amount, wallet.decimals)}</td>
                  <td>{entry.balanceAfter == null ? '—' : formatDecimal(entry.balanceAfter, wallet.decimals)}</td>
                  <td>{formatDate(entry.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <EmptyState title="No ledger entries" detail={`No ${wallet.symbol} transactions yet.`} />}
    </section>
  )
}
