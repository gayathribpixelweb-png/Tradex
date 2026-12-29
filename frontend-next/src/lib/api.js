import axios from 'axios'

const baseURL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000/api'
export const AUTH_REQUEST_TIMEOUT_MS = 10_000

export const api = axios.create({
  baseURL,
  withCredentials: true,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
})

let accessToken = null
let accessTokenVersion = 0

export const setAccessToken = (token) => {
  accessToken = token
  accessTokenVersion += 1
}

export const getAccessToken = () => accessToken

api.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`
  }
  return config
})

let refreshPromise = null

export const refreshAccessToken = () => {
  if (!refreshPromise) {
    const tokenVersion = accessTokenVersion
    refreshPromise = axios
      .post(`${baseURL}/auth/refresh`, undefined, {
        withCredentials: true,
        timeout: AUTH_REQUEST_TIMEOUT_MS,
      })
      .then((response) => {
        const token = response.data?.data?.accessToken
        if (!token) {
          throw new Error('Refresh response did not contain an access token')
        }
        if (accessTokenVersion === tokenVersion) setAccessToken(token)
        return response
      })
      .finally(() => {
        refreshPromise = null
      })
  }
  return refreshPromise
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config
    const status = error.response?.status
    const url = original?.url || ''
    const isAuthRequest = /\/auth\/(login|register|refresh|logout|me)(?:$|[?#])/.test(url)

    if (
      status === 401 &&
      original &&
      !original._retry &&
      !isAuthRequest
    ) {
      original._retry = true
      try {
        await refreshAccessToken()
        original.headers.Authorization = `Bearer ${accessToken}`
        return api(original)
      } catch (refreshError) {
        setAccessToken(null)
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('tradex:unauthorized'))
        }
        throw refreshError
      }
    }
    return Promise.reject(error)
  },
)
