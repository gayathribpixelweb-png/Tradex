"use client"

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { adminApi } from '../lib/services'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'

export default function AdminUsersPage() {
  const [status, setStatus] = useState({})
  const queryClient = useQueryClient()
  const users = useQuery({ queryKey: ['admin-users'], queryFn: async () => (await adminApi.users({ limit: 100 })).data.data.users })
  const mutate = useMutation({
    mutationFn: ({ id, value }) => adminApi.setStatus(id, value),
    onSuccess: () => {
      toast.success('User status updated')
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
    },
    onError: (error) => toast.error(error.response?.data?.message || 'Unable to update user'),
  })

  return (
    <div className="page-stack">
      <div className="page-heading"><div><span className="eyebrow">ADMINISTRATION</span><h1>User management</h1></div></div>
      <section className="panel">
        {users.isLoading ? <Skeleton rows={7} /> : users.isError ? <ErrorState /> : users.data?.length ? (
          <div className="table-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Account</th><th>KYC</th><th>Status action</th></tr></thead><tbody>
            {users.data.map((user) => (
              <tr key={user.id}>
                <td><strong>{user.username}</strong><small>{user.email}</small></td>
                <td>{user.role}</td>
                <td><StatusBadge status={user.status} /></td>
                <td><StatusBadge status={user.kycStatus} /></td>
                <td>
                  <div className="table-action">
                    <select value={status[user.id] || user.status} onChange={(event) => setStatus({ ...status, [user.id]: event.target.value })}>
                      {['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'BANNED'].map((value) => <option value={value} key={value}>{value}</option>)}
                    </select>
                    <button className="button secondary small" type="button" onClick={() => mutate.mutate({ id: user.id, value: status[user.id] || user.status })} disabled={mutate.isPending}>Apply</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody></table></div>
        ) : <EmptyState title="No users" />}
      </section>
    </div>
  )
}
