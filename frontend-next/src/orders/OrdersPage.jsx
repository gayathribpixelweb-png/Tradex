"use client"

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { tradingApi } from '../lib/services'
import { formatDecimal, formatDate } from '../lib/format'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'
import ConfirmDialog from '../components/ConfirmDialog'

export default function OrdersPage() {
  const [tab, setTab] = useState('open')
  const [cancelId, setCancelId] = useState(null)
  const queryClient = useQueryClient()

  const orders = useQuery({
    queryKey: ['orders', tab],
    queryFn: async () => tab === 'open'
      ? (await tradingApi.orders({ open: true })).data.data.orders
      : (await tradingApi.orders()).data.data.orders,
  })
  const trades = useQuery({
    queryKey: ['trade-history'],
    queryFn: async () => (await tradingApi.trades()).data.data.trades,
  })

  const cancel = useMutation({
    mutationFn: (id) => tradingApi.cancelOrder(id),
    onSuccess: () => {
      toast.success('Order cancelled')
      setCancelId(null)
      queryClient.invalidateQueries({ queryKey: ['orders'] })
      queryClient.invalidateQueries({ queryKey: ['wallets'] })
    },
    onError: (error) => {
      toast.error(error.response?.data?.message || 'Unable to cancel order')
      setCancelId(null)
    },
  })

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">ACTIVITY</span><h1>Order center</h1></div>
      </div>
      <section className="panel">
        <div className="tabs">
          <button className={tab === 'open' ? 'active' : ''} type="button" onClick={() => setTab('open')}>Open orders</button>
          <button className={tab === 'history' ? 'active' : ''} type="button" onClick={() => setTab('history')}>Order history</button>
          <button className={tab === 'trades' ? 'active' : ''} type="button" onClick={() => setTab('trades')}>Trade history</button>
        </div>

        {(tab === 'open' || tab === 'history') && (
          orders.isLoading ? <Skeleton rows={6} /> : orders.isError ? <ErrorState /> : orders.data?.length ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Pair</th><th>Side</th><th>Type</th><th>Price</th><th>Quantity</th><th>Filled</th><th>Status</th><th>Date</th><th></th></tr></thead>
                <tbody>
                  {orders.data
                    .filter((order) => tab === 'history' || ['PENDING', 'OPEN', 'PARTIALLY_FILLED'].includes(order.status))
                    .map((order) => (
                      <tr key={order.id}>
                        <td><strong>{order.symbol}</strong></td>
                        <td className={order.side === 'BUY' ? 'positive-text' : 'negative-text'}>{order.side}</td>
                        <td>{order.orderType}</td>
                        <td>{order.price == null ? 'Market' : formatDecimal(order.price, 18)}</td>
                        <td>{formatDecimal(order.quantity, 18)}</td>
                        <td>{formatDecimal(order.filledQuantity, 18)}</td>
                        <td><StatusBadge status={order.status} /></td>
                        <td>{formatDate(order.createdAt)}</td>
                        <td>
                          {['PENDING', 'OPEN', 'PARTIALLY_FILLED'].includes(order.status) && (
                            <button className="text-button negative-text" type="button" onClick={() => setCancelId(order.id)}>Cancel</button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState title={tab === 'open' ? 'No open orders' : 'No order history'} detail="Submitted orders will appear here." />
        )}

        {tab === 'trades' && (
          trades.isLoading ? <Skeleton rows={6} /> : trades.isError ? <ErrorState /> : trades.data?.length ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Pair ID</th><th>Price</th><th>Quantity</th><th>Buyer fee</th><th>Seller fee</th><th>Executed</th></tr></thead>
                <tbody>
                  {trades.data.map((trade) => (
                    <tr key={trade.id}>
                      <td>{trade.tradingPairId}</td>
                      <td>{formatDecimal(trade.price, 18)}</td>
                      <td>{formatDecimal(trade.quantity, 18)}</td>
                      <td>{formatDecimal(trade.buyerFee, 18)}</td>
                      <td>{formatDecimal(trade.sellerFee, 18)}</td>
                      <td>{formatDate(trade.executedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState title="No trade history" detail="Executed trades will appear here." />
        )}
      </section>
      <ConfirmDialog
        open={Boolean(cancelId)}
        title="Cancel order"
        description="The remaining reserved balance may return to available balance after cancellation."
        confirmLabel="Cancel order"
        danger
        loading={cancel.isPending}
        onConfirm={() => cancel.mutate(cancelId)}
        onClose={() => setCancelId(null)}
      />
    </div>
  )
}
