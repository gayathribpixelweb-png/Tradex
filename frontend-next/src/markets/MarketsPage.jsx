"use client"

import { useEffect, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Search, Star } from 'lucide-react'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import { marketApi } from '../lib/services'
import { formatDecimal } from '../lib/format'
import { EmptyState, ErrorState, Skeleton } from '../components/UI'

const FAVORITES_KEY = 'tradex.market-favorites'
const quoteFilters = ['All', 'USDT', 'BTC', 'ETH', 'Favorites']

function readMarketFavorites() {
  try {
    const saved = window.localStorage.getItem(FAVORITES_KEY)
    const parsed = saved ? JSON.parse(saved) : []
    if (!Array.isArray(parsed)) throw new Error('Stored favorites are not a list')
    return { favorites: parsed.filter((symbol) => typeof symbol === 'string'), failed: false }
  } catch {
    return { favorites: [], failed: true }
  }
}

export default function MarketsPage() {
  const [search, setSearch] = useState('')
  const [quoteFilter, setQuoteFilter] = useState('All')
  const [favorites, setFavorites] = useState([])
  const [favoritesLoaded, setFavoritesLoaded] = useState(false)
  const router = useRouter()

  const pairs = useQuery({
    queryKey: ['pairs'],
    queryFn: async () => (await marketApi.pairs()).data.data.pairs,
  })
  const assets = useQuery({
    queryKey: ['assets'],
    queryFn: async () => (await marketApi.assets()).data.data.assets,
  })

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const storedFavorites = readMarketFavorites()
      if (storedFavorites.failed) toast.error('Saved market favorites could not be loaded')
      setFavorites(storedFavorites.favorites)
      setFavoritesLoaded(true)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!favoritesLoaded) return
    try {
      window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites))
    } catch {
      toast.error('Market favorites could not be saved in this browser')
    }
  }, [favorites, favoritesLoaded])

  const activePairs = useMemo(
    () => (pairs.data || []).filter((pair) => pair.isActive),
    [pairs.data],
  )
  const tickerQueries = useQueries({
    queries: activePairs.map((pair) => ({
      queryKey: ['market-ticker', pair.symbol],
      queryFn: async () => (await marketApi.ticker(pair.symbol)).data.data.ticker,
      refetchInterval: 15_000,
      staleTime: 5_000,
    })),
  })
  const tickersBySymbol = useMemo(
    () => new Map(activePairs.map((pair, index) => [pair.symbol, tickerQueries[index]?.data])),
    [activePairs, tickerQueries],
  )
  const assetsById = useMemo(
    () => new Map((assets.data || []).map((asset) => [asset.id, asset])),
    [assets.data],
  )

  const filteredPairs = useMemo(() => {
    const term = search.trim().toLowerCase()

    return activePairs.filter((pair) => {
      const base = assetsById.get(pair.baseAssetId)
      const quote = assetsById.get(pair.quoteAssetId)
      const isFavorite = favorites.includes(pair.symbol)
      const matchesQuote = quoteFilter === 'All'
        || quoteFilter === 'Favorites'
        || pair.quoteSymbol?.toUpperCase() === quoteFilter
      const matchesFavorite = quoteFilter !== 'Favorites' || isFavorite
      const matchesSearch = !term || [
        pair.symbol,
        pair.baseSymbol,
        pair.quoteSymbol,
        base?.name,
        quote?.name,
      ].some((value) => value?.toLowerCase().includes(term))

      return matchesQuote && matchesFavorite && matchesSearch
    })
  }, [activePairs, assetsById, favorites, quoteFilter, search])

  const toggleFavorite = (symbol) => {
    setFavorites((current) => current.includes(symbol)
      ? current.filter((favorite) => favorite !== symbol)
      : [...current, symbol])
  }

  const isLoading = pairs.isLoading || assets.isLoading
  const isError = pairs.isError || assets.isError

  return (
    <div className="page-stack markets-page">
      <div className="page-heading">
        <div><span className="eyebrow">DISCOVERY / SPOT</span><h1>Markets</h1></div>
        <span className="market-category">SPOT MARKET</span>
      </div>

      <section className="panel markets-panel">
        <div className="markets-controls">
          <div className="market-filter-tabs" role="tablist" aria-label="Filter markets by quote asset">
            {quoteFilters.map((filter) => (
              <button
                className={`market-filter-tab ${quoteFilter === filter ? 'active' : ''}`}
                type="button"
                role="tab"
                aria-selected={quoteFilter === filter}
                key={filter}
                onClick={() => setQuoteFilter(filter)}
              >
                {filter === 'Favorites' && <Star size={14} fill={quoteFilter === filter ? 'currentColor' : 'none'} />}
                {filter}
              </button>
            ))}
          </div>
          <label className="market-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search pair or asset"
              aria-label="Search markets"
            />
          </label>
        </div>

        {isLoading ? <Skeleton rows={7} /> : isError ? <ErrorState message="Unable to load markets. Please try again." /> : filteredPairs.length ? (
          <div className="table-wrap markets-table-wrap">
            <table className="markets-table">
              <thead>
                <tr>
                  <th>Pair</th>
                  <th>Last price</th>
                  <th>24h change</th>
                  <th>24h volume</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredPairs.map((pair) => {
                  const base = assetsById.get(pair.baseAssetId)
                  const ticker = tickersBySymbol.get(pair.symbol)
                  const volumeDecimals = Math.min(Math.max(base?.decimals ?? 8, 2), 8)
                  const isFavorite = favorites.includes(pair.symbol)

                  return (
                    <tr className="market-row" key={pair.id}>
                      <td>
                        <div className="market-pair-cell">
                          <button
                            className={`market-favorite ${isFavorite ? 'selected' : ''}`}
                            type="button"
                            aria-label={`${isFavorite ? 'Remove' : 'Add'} ${pair.symbol} ${isFavorite ? 'from' : 'to'} favorites`}
                            aria-pressed={isFavorite}
                            onClick={() => toggleFavorite(pair.symbol)}
                          >
                            <Star size={16} fill={isFavorite ? 'currentColor' : 'none'} />
                          </button>
                          <span className="market-coin-icon" aria-hidden="true">
                            {pair.baseSymbol?.slice(0, 2)}
                          </span>
                          <span className="market-pair-copy">
                            <strong>{pair.baseSymbol}/{pair.quoteSymbol}</strong>
                            <small>{base?.name || pair.baseSymbol}</small>
                          </span>
                        </div>
                      </td>
                      <td className="market-number">
                        {ticker?.lastPrice == null
                          ? '—'
                          : formatDecimal(ticker.lastPrice, pair.pricePrecision ?? 8)}
                        {ticker?.lastPrice != null && <small>{pair.quoteSymbol}</small>}
                      </td>
                      <td>
                        <span
                          className="market-change neutral"
                          title="24-hour percentage change is not provided by the current market API"
                        >
                          —
                        </span>
                      </td>
                      <td className="market-number">
                        {ticker?.volume24h == null ? '—' : formatDecimal(ticker.volume24h, volumeDecimals)}
                        {ticker?.volume24h != null && <small>{pair.baseSymbol}</small>}
                      </td>
                      <td>
                        <button
                          className="button secondary small market-trade-button"
                          type="button"
                          onClick={() => router.push(`/trade/${encodeURIComponent(pair.symbol)}`)}
                        >
                          Trade <ArrowUpRight size={14} />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title={quoteFilter === 'Favorites' ? 'No favorite markets yet' : 'No markets found'}
            detail={quoteFilter === 'Favorites'
              ? 'Star a trading pair to add it to your favorites.'
              : 'Try a different search or quote-asset filter.'}
          />
        )}
      </section>
    </div>
  )
}
