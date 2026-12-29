"use client"

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'
import { adminApi } from '../lib/services'
import { formatDate, formatDecimal } from '../lib/format'

const PAGE_SIZE = 50

export default function AdminWithdrawalsPage() {
  const [offset, setOffset] = useState(0)
  const withdrawals = useQuery({
    queryKey: ['admin-withdrawals', offset],
    queryFn: async () => (await adminApi.withdrawals({ limit: PAGE_SIZE, offset })).data.data,
  })

  const items = withdrawals.data?.withdrawals || []
  const total = withdrawals.data?.total || 0

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">ADMINISTRATION</span><h1>Withdrawal history</h1></div>
      </div>
      <div className="notice"><strong>DEMO MODE.</strong> These are simulated balance debits. No cryptocurrency is sent to the listed destination.</div>
      <section className="panel">
        {withdrawals.isLoading ? <Skeleton rows={7} /> : withdrawals.isError ? <ErrorState /> : items.length ? (
          <>
            <div className="table-wrap">
              <table>
                <thead><tr><th>User</th><th>Asset / network</th><th>Amount</th><th>Fee</th><th>Demo destination</th><th>Status</th><th>Requested</th><th>Type</th></tr></thead>
                <tbody>
                  {items.map((withdrawal) => (
                    <tr key={withdrawal.id}>
                      <td><strong>{withdrawal.username || '—'}</strong><small>{withdrawal.userEmail}</small></td>
                      <td><strong>{withdrawal.assetSymbol}</strong><small>{withdrawal.networkName || withdrawal.networkCode}</small></td>
                      <td className="mono">{formatDecimal(withdrawal.amount)}</td>
                      <td className="mono">{formatDecimal(withdrawal.fee)}</td>
                      <td className="mono" title={withdrawal.destinationAddress}>{withdrawal.destinationAddress ? `${withdrawal.destinationAddress.slice(0, 12)}…` : '—'}</td>
                      <td><StatusBadge status={withdrawal.status} /></td>
                      <td>{formatDate(withdrawal.createdAt)}</td>
                      <td>SIMULATED</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pagination-controls">
              <span>{total ? `${offset + 1}–${Math.min(offset + items.length, total)} of ${total}` : 'No records'}</span>
              <div>
                <button className="button secondary small" type="button" onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))} disabled={offset === 0}>Previous</button>
                <button className="button secondary small" type="button" onClick={() => setOffset(offset + PAGE_SIZE)} disabled={offset + items.length >= total}>Next</button>
              </div>
            </div>
          </>
        ) : <EmptyState title="No withdrawal history" detail="Simulated user withdrawals will appear here." />}
      </section>
    </div>
  )
}
