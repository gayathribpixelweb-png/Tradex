"use client"

import { useQuery } from '@tanstack/react-query'
import { Landmark, ScrollText, ShieldCheck, Users } from 'lucide-react'
import { kycApi, adminApi } from '../lib/services'
import { EmptyState, ErrorState, Skeleton } from '../components/UI'

export default function AdminDashboard() {
  const users = useQuery({ queryKey: ['admin-users'], queryFn: async () => (await adminApi.users({ limit: 100 })).data.data.users })
  const pending = useQuery({ queryKey: ['pending-kyc'], queryFn: async () => (await kycApi.pending()).data.data })
  const logs = useQuery({ queryKey: ['admin-audit'], queryFn: async () => (await adminApi.auditLogs({ limit: 8 })).data.data.logs })

  return (
    <div className="page-stack">
      <div className="page-heading"><div><span className="eyebrow">CONTROL</span><h1>Admin overview</h1></div></div>
      {users.isLoading || pending.isLoading ? <Skeleton rows={4} /> : users.isError || pending.isError ? <ErrorState /> : (
        <section className="metric-grid">
          <article className="metric-card"><div className="metric-icon blue"><Users size={18} /></div><span>Users</span><strong>{users.data?.length || 0}</strong></article>
          <article className="metric-card"><div className="metric-icon yellow"><ShieldCheck size={18} /></div><span>Pending KYC</span><strong>{pending.data?.length || 0}</strong></article>
          <article className="metric-card"><div className="metric-icon green"><Landmark size={18} /></div><span>Financial mode</span><strong>DEMO</strong></article>
          <article className="metric-card"><div className="metric-icon blue"><ScrollText size={18} /></div><span>Audit records</span><strong>{logs.data?.length || 0}</strong></article>
        </section>
      )}
      <section className="panel">
        <div className="panel-heading"><div><span className="eyebrow">RECENT</span><h2>Audit activity</h2></div></div>
        {logs.isLoading ? <Skeleton rows={5} /> : logs.isError ? <ErrorState /> : logs.data?.length ? (
          <div className="table-wrap"><table><thead><tr><th>Action</th><th>Entity</th><th>Actor</th><th>Time</th></tr></thead><tbody>
            {logs.data.map((log) => <tr key={log.id}><td><strong>{log.action}</strong></td><td>{log.entityType || '—'}</td><td>{log.actorEmail || 'System'}</td><td>{new Date(log.createdAt).toLocaleString()}</td></tr>)}
          </tbody></table></div>
        ) : <EmptyState title="No audit events" detail="Security-sensitive actions will appear here." />}
      </section>
    </div>
  )
}
