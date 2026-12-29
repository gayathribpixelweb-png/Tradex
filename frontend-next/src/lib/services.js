import { api, AUTH_REQUEST_TIMEOUT_MS } from './api'

export const authApi = {
  sendRegistrationOtp: (data) => api.post('/auth/register/send-otp', data),
  resendRegistrationOtp: (registrationId) => api.post('/auth/register/resend-otp', { registrationId }),
  verifyRegistrationOtp: (data) => api.post('/auth/register/verify-otp', data),
  login: (data) => api.post('/auth/login', data),
  refresh: () => api.post('/auth/refresh'),
  logout: () => api.post('/auth/logout'),
  me: () => api.get('/auth/me', { timeout: AUTH_REQUEST_TIMEOUT_MS }),
}

export const userApi = {
  profile: () => api.get('/users/me'),
  updateProfile: (data) => api.patch('/users/me', data),
  changePassword: (data) => api.post('/users/change-password', data),
}

export const kycApi = {
  submit: (data) => api.post('/kyc/submit', data),
  status: () => api.get('/kyc/status'),
  pending: () => api.get('/kyc/admin/pending'),
  review: (id, data) => api.patch(`/kyc/admin/${id}/review`, data),
}

export const marketApi = {
  assets: () => api.get('/assets'),
  asset: (id) => api.get(`/assets/${encodeURIComponent(id)}`),
  networks: () => api.get('/networks'),
  assetNetworks: (id) => api.get(`/assets/${encodeURIComponent(id)}/networks`),
  pairs: () => api.get('/pairs'),
  pair: (symbol) => api.get(`/pairs/${encodeURIComponent(symbol)}`),
  orderBook: (symbol, limit = 50) => api.get(`/pairs/${encodeURIComponent(symbol)}/orderbook`, { params: { limit } }),
  trades: (symbol, limit = 50) => api.get(`/pairs/${encodeURIComponent(symbol)}/trades`, { params: { limit } }),
  candles: (symbol, interval = '1h', limit = 500) => api.get(`/pairs/${encodeURIComponent(symbol)}/candles`, { params: { interval, limit } }),
  ticker: (symbol) => api.get(`/pairs/${encodeURIComponent(symbol)}/ticker`),
}

export const walletApi = {
  list: () => api.get('/wallets'),
  detail: (id) => api.get(`/wallets/${id}`),
  transactions: (id, params) => api.get(`/wallets/${id}/transactions`, { params }),
}

export const depositApi = {
  list: () => api.get('/deposits'),
  request: (data) => api.post('/deposits', data),
}

export const withdrawalApi = {
  list: () => api.get('/withdrawals'),
  request: (data) => api.post('/withdrawals', data),
}

export const tradingApi = {
  placeOrder: (data) => api.post('/trading/orders', data),
  orders: (params) => api.get('/trading/orders', { params }),
  cancelOrder: (id) => api.post(`/trading/orders/${id}/cancel`),
  trades: (params) => api.get('/trading/trades', { params }),
}

export const adminApi = {
  assetNetworks: () => api.get('/admin/asset-networks'),
  saveAssetNetwork: (data) => api.post('/admin/asset-networks', data),
  createAssetSimulationNetwork: (data) => api.post('/admin/asset-networks/simulation', data),
  deposits: (params) => api.get('/admin/deposits', { params }),
  withdrawals: (params) => api.get('/admin/withdrawals', { params }),
  users: (params) => api.get('/admin/users', { params }),
  setStatus: (id, status) => api.patch(`/admin/users/${id}/status`, { status }),
  auditLogs: (params) => api.get('/admin/audit-logs', { params }),
  createAsset: (data) => api.post('/admin/assets', data),
  updateAsset: (id, data) => api.patch(`/admin/assets/${id}`, data),
  createPair: (data) => api.post('/admin/pairs', data),
  updatePair: (id, data) => api.patch(`/admin/pairs/${id}`, data),
}
