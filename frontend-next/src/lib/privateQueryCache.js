const privateQueryRoots = new Set([
  'wallets',
  'wallet-transactions',
  'orders',
  'trade-history',
  'profile',
  'kyc-status',
  'deposits',
  'withdrawals',
  'terminal-orders',
  'pending-kyc',
])

const isPrivateQuery = (query) => {
  const root = query.queryKey[0]
  return typeof root === 'string'
    && (privateQueryRoots.has(root) || root.startsWith('admin-'))
}

export const removePrivateQueries = (queryClient) => {
  queryClient.removeQueries({ predicate: isPrivateQuery })
}
