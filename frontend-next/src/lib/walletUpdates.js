export const subscribeToWalletUpdates = (socket, queryClient) => {
  const handleWalletUpdate = () => {
    queryClient.invalidateQueries({ queryKey: ['wallets'] })
    queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] })
  }

  socket.on('wallet:update', handleWalletUpdate)
  return () => socket.off('wallet:update', handleWalletUpdate)
}
