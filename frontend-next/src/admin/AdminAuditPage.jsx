"use client"

import { useQuery } from '@tanstack/react-query'
import { adminApi } from '../lib/services'
import { formatDate } from '../lib/format'
import { EmptyState, ErrorState, Skeleton } from '../components/UI'

export default function AdminAuditPage() {
  const logs = useQuery({
    queryKey: ['admin-audit'],
    queryFn: async () => (await adminApi.auditLogs({ limit: 100 })).data.data.logs,
  })

  return (
    <div className="page-stack">
      <div className="page-heading"><div><span className="eyebrow">SYSTEM</span><h1>Audit logs</h1></div></div>
      <section className="panel">
        {logs.isLoading ? <Skeleton rows={8} /> : logs.isError ? <ErrorState /> : logs.data?.length ? (
          <div className="table-wrap"><table><thead><tr><th>Action</th><th>Entity</th><th>Entity ID</th><th>Actor</th><th>Details</th><th>Time</th></tr></thead><tbody>
            {logs.data.map((log) => (
              <tr key={log.id}>
                <td><strong>{log.action}</strong></td>
                <td>{log.entityType || '—'}</td>
                <td className="mono">{log.entityId || '—'}</td>
                <td>{log.actorEmail || 'System'}</td>
                <td className="mono">{log.details ? JSON.stringify(log.details) : '—'}</td>
                <td>{formatDate(log.createdAt)}</td>
              </tr>
            ))}
          </tbody></table></div>
        ) : <EmptyState title="No audit logs" />}
      </section>
    </div>
  )
}
