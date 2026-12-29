"use client"

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { kycApi } from '../lib/services'
import { useAuth } from '../context/authContextValue'
import { ErrorState, Spinner } from './UI'

export const isKycExemptPath = (pathname) =>
  pathname === '/kyc'
  || pathname === '/markets'
  || pathname === '/trade'
  || pathname.startsWith('/trade/')

export function ProtectedRoute({ children }) {
  const { user, loading } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  useEffect(() => {
    if (!loading && !user) router.replace(`/login?from=${encodeURIComponent(pathname)}`)
  }, [loading, user, router, pathname])
  if (loading) return <div className="route-loading route-loading--compact"><Spinner label="Restoring session" /></div>
  if (!user) return <div className="route-loading"><Spinner label="Redirecting" /></div>
  return children
}

export function PublicOnlyRoute({ children }) {
  const { user, loading } = useAuth()
  const router = useRouter()
  useEffect(() => {
    if (!loading && user) router.replace('/dashboard')
  }, [loading, user, router])
  if (user) return <div className="route-loading"><Spinner label="Redirecting" /></div>
  return children
}

export function AdminRoute({ children }) {
  const { user, loading } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  useEffect(() => {
    if (!loading && !user) router.replace(`/login?from=${encodeURIComponent(pathname)}`)
    if (!loading && user && user.role !== 'SUPER_ADMIN') router.replace('/dashboard')
  }, [loading, user, router, pathname])
  if (loading) return <div className="route-loading"><Spinner label="Checking permissions" /></div>
  if (!user) return <div className="route-loading"><Spinner label="Redirecting" /></div>
  if (user.role !== 'SUPER_ADMIN') return <div className="route-loading"><Spinner label="Redirecting" /></div>
  return children
}

export function KycApprovalRoute({ children }) {
  const { user, loading } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  const isExemptPath = isKycExemptPath(pathname)
  const kyc = useQuery({
    queryKey: ['kyc-status'],
    enabled: !loading && Boolean(user) && user.role !== 'SUPER_ADMIN',
    queryFn: async () => (await kycApi.status()).data.data,
    staleTime: 0,
  })

  useEffect(() => {
    if (!loading && !user) router.replace(`/login?from=${encodeURIComponent(pathname)}`)
    if (
      !loading
      && user
      && user.role !== 'SUPER_ADMIN'
      && !isExemptPath
      && kyc.isSuccess
      && kyc.data?.kycStatus !== 'APPROVED'
    ) {
      router.replace('/kyc')
    }
  }, [loading, user, router, pathname, isExemptPath, kyc.isSuccess, kyc.data?.kycStatus])

  if (loading) return <div className="route-loading route-loading--compact"><Spinner label="Restoring session" /></div>
  if (!user) return <div className="route-loading"><Spinner label="Redirecting" /></div>
  if (user.role === 'SUPER_ADMIN') return children
  if (isExemptPath) return children
  if (kyc.isLoading) return <div className="route-loading route-loading--compact"><Spinner label="Checking KYC approval" /></div>
  if (kyc.isError) {
    return (
      <div className="route-loading">
        <ErrorState message="Could not verify KYC status. Please retry." />
      </div>
    )
  }
  if (kyc.data?.kycStatus !== 'APPROVED') {
    return <div className="route-loading"><Spinner label="Redirecting to KYC" /></div>
  }
  return children
}
