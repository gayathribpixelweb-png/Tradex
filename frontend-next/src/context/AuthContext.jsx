"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { authApi } from '../lib/services'
import { setAccessToken } from '../lib/api'
import { removePrivateQueries } from '../lib/privateQueryCache'
import { AuthContext } from './authContextValue'

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const queryClient = useQueryClient()
  const privateCacheCleared = useRef(false)
  const restorationPromise = useRef(null)
  const authRevision = useRef(0)

  const clearPrivateCache = useCallback(() => {
    if (privateCacheCleared.current) return
    privateCacheCleared.current = true
    removePrivateQueries(queryClient)
  }, [queryClient])

  const refreshSession = useCallback(() => {
    if (restorationPromise.current) return restorationPromise.current

    const revision = authRevision.current
    const pending = (async () => {
      try {
        const me = await authApi.me()
        if (revision !== authRevision.current) return false

        const responseData = me.data?.data
        if (responseData?.accessToken) setAccessToken(responseData.accessToken)
        privateCacheCleared.current = false
        setUser(responseData?.user || null)
        return true
      } catch {
        if (revision === authRevision.current) {
          setAccessToken(null)
          clearPrivateCache()
          setUser(null)
        }
        return false
      } finally {
        setLoading(false)
      }
    })()

    restorationPromise.current = pending
    const clearPending = () => {
      if (restorationPromise.current === pending) restorationPromise.current = null
    }
    void pending.then(clearPending, clearPending)
    return pending
  }, [clearPrivateCache])

  useEffect(() => {
    const startup = window.setTimeout(() => {
      refreshSession()
    }, 0)
    const handleUnauthorized = () => {
      authRevision.current += 1
      clearPrivateCache()
      setUser(null)
      setLoading(false)
    }
    window.addEventListener('tradex:unauthorized', handleUnauthorized)
    return () => {
      window.clearTimeout(startup)
      window.removeEventListener('tradex:unauthorized', handleUnauthorized)
    }
  }, [clearPrivateCache, refreshSession])

  const login = useCallback(async (credentials) => {
    authRevision.current += 1
    if (restorationPromise.current) await restorationPromise.current
    const response = await authApi.login(credentials)
    clearPrivateCache()
    privateCacheCleared.current = false
    const token = response.data?.data?.accessToken
    if (token) setAccessToken(token)
    setUser(response.data?.data?.user || null)
    setLoading(false)
    return response
  }, [clearPrivateCache])

  const logout = useCallback(async () => {
    authRevision.current += 1
    try {
      if (restorationPromise.current) await restorationPromise.current
      await authApi.logout()
    } finally {
      clearPrivateCache()
      setAccessToken(null)
      setUser(null)
      setLoading(false)
    }
  }, [clearPrivateCache])

  const value = useMemo(
    () => ({ user, loading, login, logout, refreshSession }),
    [user, loading, login, logout, refreshSession],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
