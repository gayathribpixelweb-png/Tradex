"use client"

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { kycApi } from '../lib/services'
import { EmptyState, ErrorState, Skeleton } from '../components/UI'

export default function AdminKycPage() {
  const [selected, setSelected] = useState(null)
  const [decision, setDecision] = useState('APPROVED')
  const [reason, setReason] = useState('')
  const [open, setOpen] = useState(false)
  const queryClient = useQueryClient()
  const pending = useQuery({ queryKey: ['pending-kyc'], queryFn: async () => (await kycApi.pending()).data.data })
  const review = useMutation({
    mutationFn: ({ id, data }) => kycApi.review(id, data),
    onSuccess: () => {
      toast.success('KYC decision recorded')
      setOpen(false)
      setSelected(null)
      setReason('')
      queryClient.invalidateQueries({ queryKey: ['pending-kyc'] })
    },
    onError: (error) => toast.error(error.response?.data?.message || 'Unable to review KYC'),
  })

  const confirm = () => {
    if (decision === 'REJECTED' && !reason.trim()) {
      toast.error('A rejection reason is required')
      return
    }
    review.mutate({ id: selected.id, data: { decision, rejectionReason: decision === 'REJECTED' ? reason : undefined } })
  }

  return (
    <div className="page-stack">
      <div className="page-heading"><div><span className="eyebrow">COMPLIANCE</span><h1>KYC review</h1></div></div>
      <section className="panel">
        {pending.isLoading ? <Skeleton rows={6} /> : pending.isError ? <ErrorState /> : pending.data?.length ? (
          <div className="table-wrap"><table><thead><tr><th>Applicant</th><th>Country</th><th>Document</th><th>Number</th><th>Submitted</th><th>Decision</th></tr></thead><tbody>
            {pending.data.map((record) => (
              <tr key={record.id}>
                <td><strong>{record.fullName}</strong></td><td>{record.country}</td><td>{record.documentType}</td><td>{record.documentNumber || '—'}</td><td>{new Date(record.createdAt).toLocaleString()}</td>
                <td><button className="button secondary small" type="button" onClick={() => { setSelected(record); setDecision('APPROVED'); setOpen(true) }}>Review</button></td>
              </tr>
            ))}
          </tbody></table></div>
        ) : <EmptyState title="No pending KYC records" />}
      </section>
      {open && (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog">
            <strong className="dialog-title">Review {selected?.fullName}</strong>
            <p className="dialog-description">Admin decisions cannot be reversed through this interface.</p>
            <label className="dialog-field">Decision<select value={decision} onChange={(event) => setDecision(event.target.value)}><option value="APPROVED">APPROVED</option><option value="REJECTED">REJECTED</option></select></label>
            {decision === 'REJECTED' && <label className="dialog-field">Rejection reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} /></label>}
            <div className="dialog-actions"><button className="button secondary" type="button" onClick={() => setOpen(false)}>Cancel</button><button className="button primary" type="button" onClick={confirm} disabled={review.isPending}>Submit decision</button></div>
          </div>
        </div>
      )}
    </div>
  )
}
