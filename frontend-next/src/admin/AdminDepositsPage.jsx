"use client"

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'
import { adminApi } from '../lib/services'
import { formatDate, formatDecimal } from '../lib/format'

const PAGE_SIZE = 50

export default function AdminDepositsPage() {
  const [offset, setOffset] = useState(0)
  const deposits = useQuery({
    queryKey: ['admin-deposits', offset],
    queryFn: async () => (await adminApi.deposits({ limit: PAGE_SIZE, offset })).data.data,
  })

  const items = deposits.data?.deposits || []
  const total = deposits.data?.total || 0

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">ADMINISTRATION</span><h1>Deposit history</h1></div>
      </div>
      <div className="notice"><strong>DEMO MODE.</strong> These are simulated balance credits, not blockchain deposits.</div>
      <section className="panel">
        {deposits.isLoading ? <Skeleton rows={7} /> : deposits.isError ? <ErrorState /> : items.length ? (
          <>
            <div className="table-wrap">
              <table>
                <thead><tr><th>User</th><th>Asset / network</th><th>Amount</th><th>Status</th><th>Created</th><th>Type</th></tr></thead>
                <tbody>
                  {items.map((deposit) => (
                    <tr key={deposit.id}>
                      <td><strong>{deposit.username || '—'}</strong><small>{deposit.userEmail}</small></td>
                      <td><strong>{deposit.assetSymbol}</strong><small>{deposit.networkName || deposit.networkCode}</small></td>
                      <td className="mono">{formatDecimal(deposit.amount)}</td>
                      <td><StatusBadge status={deposit.status} /></td>
                      <td>{formatDate(deposit.createdAt)}</td>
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
        ) : <EmptyState title="No deposit history" detail="Simulated user deposits will appear here." />}
      </section>
    </div>
  )
}
