"use client"

import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  TickMarkType,
} from 'lightweight-charts'
import { marketApi, tradingApi, walletApi } from '../lib/services'
import { formatDecimal, formatDate } from '../lib/format'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'
import ConfirmDialog from '../components/ConfirmDialog'
import { io } from 'socket.io-client'
import { getAccessToken } from '../lib/api'
import Decimal from 'decimal.js'

const chartTimeZone = 'Asia/Kolkata'
const numericPattern = /^(?:\d+(?:\.\d*)?|\.\d+)$/
const orderFormFields = ['tradingPair', 'price', 'quantity']

const parsePositiveDecimal = (value, label) => {
  const normalizedValue = value.trim()
  if (!normalizedValue) return { error: `${label} is required` }
  if (!numericPattern.test(normalizedValue)) {
    return { error: `Enter a valid positive ${label.toLowerCase()}` }
  }

  try {
    const decimalValue = new Decimal(normalizedValue)
    if (!decimalValue.isFinite() || !decimalValue.gt(0)) {
      return { error: `${label} must be greater than zero` }
    }
    return { value: decimalValue }
  } catch {
    return { error: `Enter a valid positive ${label.toLowerCase()}` }
  }
}

const countDecimalPlaces = (value) => {
  const normalizedValue = value.toFixed()
  return Math.max(0, (normalizedValue.split('.')[1] || '').length)
}

const estimateMarketBuyCost = (quantity, pairId, asks, orders) => {
  if (!Array.isArray(asks) || !Array.isArray(orders)) return null

  const ownSellQuantities = new Map()
  try {
    orders.forEach((order) => {
      if (
        String(order.tradingPairId) !== String(pairId)
        || order.side !== 'SELL'
        || order.orderType !== 'LIMIT'
      ) {
        return
      }
      const remaining = new Decimal(String(order.quantity))
        .minus(new Decimal(String(order.filledQuantity || 0)))
      if (!remaining.isFinite() || !remaining.gt(0)) return

      const priceKey = new Decimal(String(order.price)).toFixed()
      ownSellQuantities.set(
        priceKey,
        (ownSellQuantities.get(priceKey) || new Decimal(0)).plus(remaining),
      )
    })

    let remainingQuantity = quantity
    let estimatedCost = new Decimal(0)
    for (const ask of asks) {
      const price = new Decimal(String(ask.price))
      const levelQuantity = new Decimal(String(ask.quantity))
      if (!price.isFinite() || !levelQuantity.isFinite() || !price.gt(0)) return null

      const priceKey = price.toFixed()
      const ownQuantity = ownSellQuantities.get(priceKey) || new Decimal(0)
      const availableQuantity = Decimal.max(new Decimal(0), levelQuantity.minus(ownQuantity))
      const fillQuantity = Decimal.min(remainingQuantity, availableQuantity)
      estimatedCost = estimatedCost.plus(fillQuantity.times(price))
      remainingQuantity = remainingQuantity.minus(fillQuantity)
      if (remainingQuantity.lte(0)) return estimatedCost
    }
  } catch {
    return null
  }

  return null
}

const getResponseErrorMessage = (error) => {
  const responseData = error.response?.data
  if (typeof responseData === 'string' && responseData.trim()) return responseData.trim()
  if (typeof responseData?.message === 'string' && responseData.message.trim()) {
    return responseData.message
  }
  if (!error.response && error.request) {
    return 'Unable to reach the server. Check your connection and try again.'
  }
  return 'Unable to submit order'
}

const getBackendFieldErrors = (error) => {
  const issues = error.response?.data?.errors
  if (!Array.isArray(issues)) return {}

  return issues.reduce((fieldErrors, issue) => {
    const field = issue?.field === 'tradingPairId' ? 'tradingPair' : issue?.field
    if (orderFormFields.includes(field) && typeof issue?.message === 'string') {
      fieldErrors[field] = fieldErrors[field]
        ? `${fieldErrors[field]} ${issue.message}`
        : issue.message
    }
    return fieldErrors
  }, {})
}

function RequiredLabel({ children }) {
  return (
    <span>
      {children}<span className="required-marker" aria-hidden="true"> *</span>
    </span>
  )
}

function FieldError({ id, message }) {
  if (!message) return null
  return <small id={id} className="field-error" role="alert">{message}</small>
}

function formatChartTime(time, tickMarkType) {
  const date = new Date(Number(time) * 1000)
  if (!Number.isFinite(date.getTime())) return ''

  const options = {
    default: {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    },
    [TickMarkType.Year]: { year: 'numeric' },
    [TickMarkType.Month]: { month: 'short', year: '2-digit' },
    [TickMarkType.DayOfMonth]: { day: '2-digit', month: 'short' },
    [TickMarkType.Time]: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
    [TickMarkType.TimeWithSeconds]: {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    },
  }

  return new Intl.DateTimeFormat('en-IN', {
    timeZone: chartTimeZone,
    ...(options[tickMarkType] || options.default),
  }).format(date)
}

export default function TradingPage({ symbol: routeSymbol }) {
  const [selectedSymbol, setSelectedSymbol] = useState(routeSymbol || '')
  const [timeframe, setTimeframe] = useState('1h')
  const [side, setSide] = useState('BUY')
  const [orderType, setOrderType] = useState('LIMIT')
  const [price, setPrice] = useState('')
  const [quantity, setQuantity] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [touched, setTouched] = useState({})
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [socketConnected, setSocketConnected] = useState(false)
  const submitting = useRef(false)
  const queryClient = useQueryClient()
  const chartRef = useRef(null)
  const chartInstance = useRef(null)
  const candleSeries = useRef(null)
  const volumeSeries = useRef(null)
  const lastPriceLine = useRef(null)
  const fittedChartKey = useRef(null)
  const chartDataRef = useRef({ key: null, data: [] })
  const pendingRefreshesRef = useRef({
    pairSymbols: new Set(),
    orderBookCandleSymbols: new Set(),
    orders: false,
    wallets: false,
  })
  const refreshTimerRef = useRef(null)

  const queueRefresh = useCallback((refresh) => {
    const pending = pendingRefreshesRef.current
    if (refresh.pairSymbol) pending.pairSymbols.add(refresh.pairSymbol)
    if (refresh.orderBookCandleSymbol) {
      pending.orderBookCandleSymbols.add(refresh.orderBookCandleSymbol)
    }
    pending.orders ||= Boolean(refresh.orders)
    pending.wallets ||= Boolean(refresh.wallets)

    if (refreshTimerRef.current !== null) return
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null
      const updates = pendingRefreshesRef.current
      pendingRefreshesRef.current = {
        pairSymbols: new Set(),
        orderBookCandleSymbols: new Set(),
        orders: false,
        wallets: false,
      }

      for (const symbol of updates.pairSymbols) {
        queryClient.invalidateQueries({ queryKey: ['ticker', symbol] })
        queryClient.invalidateQueries({ queryKey: ['orderbook', symbol] })
        queryClient.invalidateQueries({ queryKey: ['recent-trades', symbol] })
        queryClient.invalidateQueries({ queryKey: ['candles', symbol] })
      }
      for (const symbol of updates.orderBookCandleSymbols) {
        queryClient.invalidateQueries({ queryKey: ['orderbook', symbol] })
        queryClient.invalidateQueries({ queryKey: ['candles', symbol] })
      }
      if (updates.orders) {
        queryClient.invalidateQueries({ queryKey: ['terminal-orders'] })
        queryClient.invalidateQueries({ queryKey: ['orders'] })
      }
      if (updates.wallets) {
        queryClient.invalidateQueries({ queryKey: ['wallets'] })
        queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] })
      }
    }, 150)
  }, [queryClient])

  const pairs = useQuery({ queryKey: ['pairs'], queryFn: async () => (await marketApi.pairs()).data.data.pairs })

  const activeSymbol = selectedSymbol || pairs.data?.[0]?.symbol || ''

  const pair = useQuery({
    queryKey: ['pair', activeSymbol],
    enabled: Boolean(activeSymbol),
    queryFn: async () => (await marketApi.pair(activeSymbol)).data.data.pair,
  })
  const ticker = useQuery({
    queryKey: ['ticker', activeSymbol],
    enabled: Boolean(activeSymbol),
    refetchInterval: socketConnected ? false : 15_000,
    queryFn: async () => (await marketApi.ticker(activeSymbol)).data.data.ticker,
  })
  const orderBook = useQuery({
    queryKey: ['orderbook', activeSymbol],
    enabled: Boolean(activeSymbol),
    refetchInterval: socketConnected ? false : 5000,
    queryFn: async () => (await marketApi.orderBook(activeSymbol, 20)).data,
  })
  const recentTrades = useQuery({
    queryKey: ['recent-trades', activeSymbol],
    enabled: Boolean(activeSymbol),
    refetchInterval: socketConnected ? false : 5000,
    queryFn: async () => (await marketApi.trades(activeSymbol, 20)).data,
  })
  const candles = useQuery({
    queryKey: ['candles', activeSymbol, timeframe],
    enabled: Boolean(activeSymbol),
    refetchInterval: socketConnected ? false : 15_000,
    queryFn: async () => (
      await marketApi.candles(activeSymbol, timeframe)
    ).data.data.candles,
  })
  const wallets = useQuery({ queryKey: ['wallets'], queryFn: async () => (await walletApi.list()).data.data.wallets })
  const openOrders = useQuery({
    queryKey: ['terminal-orders', selectedSymbol],
    queryFn: async () => (await tradingApi.orders({ open: true })).data.data.orders,
  })

  useEffect(() => {
    if (!chartRef.current || chartInstance.current) return
    const chart = createChart(chartRef.current, {
      autoSize: true,
      layout: {
        background: { color: '#0d121a' },
        textColor: '#8792a2',
        fontFamily: '"IBM Plex Sans", "Segoe UI", sans-serif',
        fontSize: 11,
      },
      localization: {
        timeFormatter: (time) => formatChartTime(time, null),
      },
      grid: { vertLines: { color: '#18212c' }, horzLines: { color: '#18212c' } },
      rightPriceScale: {
        borderColor: '#27313e',
        scaleMargins: { top: 0.08, bottom: 0.24 },
      },
      timeScale: {
        borderColor: '#27313e',
        timeVisible: true,
        rightOffset: 6,
        minBarSpacing: 2,
        tickMarkFormatter: (time, tickMarkType) => formatChartTime(time, tickMarkType),
      },
      crosshair: {
        mode: 0,
        vertLine: { color: '#455469', width: 1, style: 2 },
        horzLine: { color: '#455469', width: 1, style: 2 },
      },
    })
    chartInstance.current = chart
    candleSeries.current = chart.addSeries(CandlestickSeries, {
      upColor: '#20c997',
      downColor: '#f06a6a',
      borderVisible: false,
      wickUpColor: '#20c997',
      wickDownColor: '#f06a6a',
    })
    volumeSeries.current = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false,
    })
    volumeSeries.current.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    })
    return () => {
      chart.remove()
      chartInstance.current = null
      candleSeries.current = null
      volumeSeries.current = null
      lastPriceLine.current = null
      fittedChartKey.current = null
      chartDataRef.current = { key: null, data: [] }
    }
  }, [])

  useEffect(() => {
    if (!candleSeries.current || !volumeSeries.current) return
    if (!candles.data) {
      candleSeries.current.setData([])
      volumeSeries.current.setData([])
      fittedChartKey.current = null
      chartDataRef.current = { key: `${activeSymbol}:${timeframe}`, data: [] }
      return
    }

    const data = candles.data.flatMap((candle) => {
      const item = {
        time: Number(candle.time),
        open: Number(candle.open),
        high: Number(candle.high),
        low: Number(candle.low),
        close: Number(candle.close),
        volume: Number(candle.volume),
      }
      if (
        !Number.isFinite(item.time)
        || !Number.isFinite(item.open)
        || !Number.isFinite(item.high)
        || !Number.isFinite(item.low)
        || !Number.isFinite(item.close)
        || !Number.isFinite(item.volume)
      ) return []
      return [item]
    })

    const chartKey = `${activeSymbol}:${timeframe}`
    const previous = chartDataRef.current
    const sameCandle = (left, right) =>
      left.time === right.time
      && left.open === right.open
      && left.high === right.high
      && left.low === right.low
      && left.close === right.close
      && left.volume === right.volume
    const sameData = previous.key === chartKey
      && previous.data.length === data.length
      && data.every((candle, index) => sameCandle(candle, previous.data[index]))

    if (!sameData) {
      const previousLast = previous.data.at(-1)
      const nextLast = data.at(-1)
      const lastCandleCanUpdate = data.length === previous.data.length
        && nextLast?.time === previousLast?.time
      const newLastCandleCanAppend = data.length === previous.data.length + 1
        && nextLast?.time > previousLast?.time
      const appendOrUpdateLast = previous.key === chartKey
        && previous.data.length > 0
        && data.length > 0
        && (lastCandleCanUpdate || newLastCandleCanAppend)
        && data.slice(0, -1).every((candle, index) => sameCandle(candle, previous.data[index]))

      if (appendOrUpdateLast) {
        candleSeries.current.update({
          time: nextLast.time,
          open: nextLast.open,
          high: nextLast.high,
          low: nextLast.low,
          close: nextLast.close,
        })
        volumeSeries.current.update({
          time: nextLast.time,
          value: nextLast.volume,
          color: nextLast.close >= nextLast.open
            ? 'rgba(32, 201, 151, 0.42)'
            : 'rgba(240, 106, 106, 0.42)',
        })
      } else {
        candleSeries.current.setData(data.map((candle) => ({
          time: candle.time,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
        })))
        volumeSeries.current.setData(data.map((candle) => ({
          time: candle.time,
          value: candle.volume,
          color: candle.close >= candle.open
            ? 'rgba(32, 201, 151, 0.42)'
            : 'rgba(240, 106, 106, 0.42)',
        })))
      }
      chartDataRef.current = { key: chartKey, data }
    }

    if (data.length && fittedChartKey.current !== chartKey) {
      chartInstance.current?.timeScale().fitContent()
      fittedChartKey.current = chartKey
    } else if (!data.length && fittedChartKey.current !== chartKey) {
      fittedChartKey.current = null
    }
  }, [activeSymbol, candles.data, timeframe])

  useEffect(() => {
    if (!candleSeries.current) return
    if (lastPriceLine.current) {
      candleSeries.current.removePriceLine(lastPriceLine.current)
      lastPriceLine.current = null
    }

    const lastPrice = Number(ticker.data?.lastPrice)
    if (!Number.isFinite(lastPrice) || ticker.data?.lastPrice == null) return
    lastPriceLine.current = candleSeries.current.createPriceLine({
      price: lastPrice,
      color: '#91a5ff',
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: true,
      title: 'LAST',
    })
  }, [ticker.data?.lastPrice])

  useEffect(() => {
    if (!activeSymbol) return
    const socket = io(process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3000', {
      auth: (callback) => callback({ token: getAccessToken() }),
      transports: ['websocket'],
      reconnection: true,
    })
    const handleConnect = () => setSocketConnected(true)
    const handleDisconnect = () => setSocketConnected(false)
    const handleConnectError = () => {
      setSocketConnected(false)
    }
    const handlePairUpdate = () => queueRefresh({ pairSymbol: activeSymbol })
    const handleOrderUpdate = () => queueRefresh({ orders: true })
    const handleWalletUpdate = () => queueRefresh({ wallets: true })

    socket.on('connect', handleConnect)
    socket.on('disconnect', handleDisconnect)
    socket.on('connect_error', handleConnectError)
    socket.on('pair:update', handlePairUpdate)
    socket.on('order:update', handleOrderUpdate)
    socket.on('wallet:update', handleWalletUpdate)
    socket.emit('subscribe:pair', activeSymbol)
    return () => {
      socket.off('connect', handleConnect)
      socket.off('disconnect', handleDisconnect)
      socket.off('connect_error', handleConnectError)
      socket.off('pair:update', handlePairUpdate)
      socket.off('order:update', handleOrderUpdate)
      socket.off('wallet:update', handleWalletUpdate)
      if (socket.connected) socket.emit('unsubscribe:pair', activeSymbol)
      socket.disconnect()
    }
  }, [activeSymbol, queueRefresh])

  useEffect(() => () => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = null
    }
    pendingRefreshesRef.current = {
      pairSymbols: new Set(),
      orderBookCandleSymbols: new Set(),
      orders: false,
      wallets: false,
    }
  }, [])

  const placeOrder = useMutation({
    mutationFn: (data) => tradingApi.placeOrder(data),
    onSuccess: () => {
      toast.success('Order submitted')
      setConfirmOpen(false)
      setQuantity('')
      setFieldErrors({})
      setTouched({})
      queueRefresh({
        orderBookCandleSymbol: activeSymbol,
        orders: true,
        wallets: true,
      })
    },
    onError: (error) => {
      const backendFieldErrors = getBackendFieldErrors(error)
      const message = getResponseErrorMessage(error)
      if (Object.keys(backendFieldErrors).length === 0) {
        if (/trading pair.*unavailable/i.test(message)) {
          backendFieldErrors.tradingPair = message
        } else if (/price/i.test(message)) {
          backendFieldErrors.price = message
        } else if (/quantity|minimum order value|available balance|wallet not found/i.test(message)) {
          backendFieldErrors.quantity = message
        }
      }
      if (Object.keys(backendFieldErrors).length > 0) {
        setFieldErrors((current) => ({ ...current, ...backendFieldErrors }))
      }
      toast.error(message)
      setConfirmOpen(false)
    },
    onSettled: () => {
      submitting.current = false
    },
  })

  const selectedPair = pair.data
  const latestCandle = candles.data?.at(-1)
  const pairWallet = side === 'BUY'
    ? wallets.data?.find((wallet) => wallet.assetId === selectedPair?.quoteAssetId)
    : wallets.data?.find((wallet) => wallet.assetId === selectedPair?.baseAssetId)

  const validateOrderValues = (values = {}) => {
    const symbol = values.symbol ?? activeSymbol
    const currentSide = values.side ?? side
    const currentOrderType = values.orderType ?? orderType
    const currentPrice = values.price ?? price
    const currentQuantity = values.quantity ?? quantity
    const supportedPair = pairs.data?.find((item) => item.symbol === symbol)
    const pairDetails = symbol === activeSymbol ? selectedPair || supportedPair : supportedPair
    const errors = {}

    if (!symbol) {
      errors.tradingPair = 'Trading pair is required'
      return errors
    }
    if (!supportedPair) {
      errors.tradingPair = 'Select a supported trading pair'
      return errors
    }
    if (
      !supportedPair.isActive
      || pairDetails?.isActive === false
      || (symbol === activeSymbol && pair.isError)
    ) {
      errors.tradingPair = 'This trading pair is unavailable'
      return errors
    }

    let parsedPrice = null
    if (currentOrderType === 'LIMIT') {
      const result = parsePositiveDecimal(currentPrice, 'Price')
      if (result.error) {
        errors.price = result.error
      } else {
        parsedPrice = result.value
        if (
          Number.isInteger(pairDetails.pricePrecision)
          && countDecimalPlaces(parsedPrice) > pairDetails.pricePrecision
        ) {
          errors.price = `Price supports at most ${pairDetails.pricePrecision} decimal places`
        }
      }
    }

    const quantityResult = parsePositiveDecimal(currentQuantity, 'Quantity')
    let parsedQuantity = null
    if (quantityResult.error) {
      errors.quantity = quantityResult.error
    } else {
      parsedQuantity = quantityResult.value
      if (
        Number.isInteger(pairDetails.quantityPrecision)
        && countDecimalPlaces(parsedQuantity) > pairDetails.quantityPrecision
      ) {
        errors.quantity = `Quantity supports at most ${pairDetails.quantityPrecision} decimal places`
      }

      if (!errors.quantity && pairDetails.minimumOrderQuantity != null) {
        const minimumQuantity = new Decimal(String(pairDetails.minimumOrderQuantity))
        if (minimumQuantity.isFinite() && parsedQuantity.lt(minimumQuantity)) {
          errors.quantity = `Minimum order quantity is ${minimumQuantity.toFixed()} ${pairDetails.baseSymbol || ''}`.trim()
        }
      }
      if (!errors.quantity && parsedQuantity.gt(10)) {
        errors.quantity = 'Maximum order quantity is 10'
      }

      if (
        !errors.quantity
        && currentSide === 'BUY'
        && currentOrderType === 'LIMIT'
        && parsedPrice
        && !errors.price
        && pairDetails.minimumOrderValue != null
      ) {
        const minimumValue = new Decimal(String(pairDetails.minimumOrderValue))
        if (
          minimumValue.isFinite()
          && parsedQuantity.times(parsedPrice).lt(minimumValue)
        ) {
          errors.quantity = `Minimum order value is ${minimumValue.toFixed()} ${pairDetails.quoteSymbol || ''}`.trim()
        }
      }
    }

    if (!parsedQuantity || errors.quantity) return errors
    if (wallets.isError) {
      errors.quantity = 'Unable to verify the available wallet balance'
      return errors
    }
    if (!Array.isArray(wallets.data)) return errors

    const walletAssetId = currentSide === 'BUY'
      ? pairDetails.quoteAssetId
      : pairDetails.baseAssetId
    const availableWallet = wallets.data.find((wallet) => wallet.assetId === walletAssetId)
    if (!availableWallet) {
      errors.quantity = `Required ${currentSide === 'BUY' ? 'quote' : 'base'}-asset wallet is unavailable`
      return errors
    }

    let availableBalance
    try {
      availableBalance = new Decimal(String(availableWallet.availableBalance))
    } catch {
      errors.quantity = 'Unable to verify the available wallet balance'
      return errors
    }
    if (!availableBalance.isFinite()) {
      errors.quantity = 'Unable to verify the available wallet balance'
      return errors
    }

    if (currentSide === 'SELL') {
      if (parsedQuantity.gt(availableBalance)) {
        errors.quantity = 'Quantity exceeds the available base-asset balance'
      }
      return errors
    }

    if (currentOrderType === 'LIMIT' && parsedPrice && !errors.price) {
      const estimatedCost = parsedQuantity.times(parsedPrice)
      if (estimatedCost.gt(availableBalance)) {
        errors.quantity = 'Order cost exceeds the available quote-asset balance'
      }
    } else if (
      currentOrderType === 'MARKET'
      && symbol === activeSymbol
      && !openOrders.isLoading
      && !openOrders.isError
    ) {
      const estimatedCost = estimateMarketBuyCost(
        parsedQuantity,
        pairDetails.id,
        orderBook.data?.data?.asks,
        openOrders.data,
      )
      if (estimatedCost && estimatedCost.gt(availableBalance)) {
        errors.quantity = 'Estimated market order cost exceeds the available quote-asset balance'
      }
    }

    return errors
  }

  const revalidateChangedFields = (values, fields) => {
    const validationErrors = validateOrderValues(values)
    setFieldErrors((current) => {
      const next = { ...current }
      let changed = false
      fields.forEach((field) => {
        if (!touched[field] && !current[field]) return
        if (field === 'price' && values.orderType === 'MARKET') {
          if (current.price) {
            delete next.price
            changed = true
          }
          return
        }
        if (validationErrors[field]) {
          if (next[field] !== validationErrors[field]) {
            next[field] = validationErrors[field]
            changed = true
          }
        } else if (current[field]) {
          delete next[field]
          changed = true
        }
      })
      return changed ? next : current
    })
  }

  const updatePair = (event) => {
    const symbol = event.target.value
    setSelectedSymbol(symbol)
    revalidateChangedFields({ symbol }, orderFormFields)
  }

  const updateSide = (nextSide) => {
    setSide(nextSide)
    revalidateChangedFields({ side: nextSide }, ['quantity'])
  }

  const updateOrderType = (nextOrderType) => {
    setOrderType(nextOrderType)
    revalidateChangedFields({ orderType: nextOrderType }, ['price', 'quantity'])
  }

  const updatePrice = (event) => {
    const nextPrice = event.target.value
    setPrice(nextPrice)
    revalidateChangedFields({ price: nextPrice }, ['price', 'quantity'])
  }

  const updateQuantity = (event) => {
    const nextQuantity = event.target.value
    setQuantity(nextQuantity)
    revalidateChangedFields({ quantity: nextQuantity }, ['quantity'])
  }

  const validateFieldOnBlur = (field) => {
    setTouched((current) => ({ ...current, [field]: true }))
    const validationErrors = validateOrderValues()
    setFieldErrors((current) => {
      const next = { ...current }
      if (validationErrors[field]) next[field] = validationErrors[field]
      else delete next[field]
      return next
    })
  }

  const reviewOrder = (event) => {
    event.preventDefault()
    if (placeOrder.isPending || submitting.current) return

    const activeFields = orderType === 'LIMIT'
      ? orderFormFields
      : ['tradingPair', 'quantity']
    setTouched((current) => ({
      ...current,
      ...Object.fromEntries(activeFields.map((field) => [field, true])),
    }))
    const validationErrors = validateOrderValues()
    setFieldErrors(validationErrors)
    if (
      pairs.isLoading
      || pair.isLoading
      || wallets.isLoading
      || Object.keys(validationErrors).length > 0
      || !selectedPair
    ) {
      return
    }
    setConfirmOpen(true)
  }

  const confirmOrder = () => {
    if (placeOrder.isPending || submitting.current || !selectedPair) return
    const validationErrors = validateOrderValues()
    setFieldErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) {
      setConfirmOpen(false)
      return
    }

    submitting.current = true
    placeOrder.mutate({
      tradingPairId: selectedPair.id,
      side,
      orderType,
      price: orderType === 'LIMIT' ? price : undefined,
      quantity: quantity.trim(),
      idempotencyKey: crypto.randomUUID(),
    })
  }

  return (
    <div className="trading-page">
      <div className={`pair-toolbar ${fieldErrors.tradingPair ? 'pair-toolbar--invalid' : ''}`}>
        <label className="pair-selector">
          <RequiredLabel>Trading pair</RequiredLabel>
          <select
            value={activeSymbol}
            onChange={updatePair}
            onBlur={() => validateFieldOnBlur('tradingPair')}
            required
            aria-invalid={Boolean(fieldErrors.tradingPair)}
            aria-describedby={fieldErrors.tradingPair ? 'trading-pair-error' : undefined}
          >
            <option value="">Select pair</option>
            {pairs.data?.map((item) => (
              <option value={item.symbol} key={item.id} disabled={!item.isActive}>
                {item.symbol}{item.isActive ? '' : ' (Unavailable)'}
              </option>
            ))}
          </select>
          <FieldError id="trading-pair-error" message={fieldErrors.tradingPair} />
        </label>
        <div className="pair-price">
          {ticker.isLoading ? <span>Loading...</span> : ticker.isError ? <span>Unavailable</span> : (
            <>
              <strong>{ticker.data?.lastPrice == null ? '—' : formatDecimal(ticker.data.lastPrice, 8)}</strong>
              <span>24h high {ticker.data?.high24h == null ? '—' : formatDecimal(ticker.data.high24h, 8)}</span>
              <span>24h low {ticker.data?.low24h == null ? '—' : formatDecimal(ticker.data.low24h, 8)}</span>
            </>
          )}
        </div>
      </div>

      <div className="trading-grid">
        <section className="panel chart-panel">
          <div className="chart-toolbar">
            <div className="chart-instrument">
              <span className="eyebrow">SPOT CHART</span>
              <strong>{activeSymbol || '—'}</strong>
              <span className="chart-market-tag">Candles</span>
            </div>
            <div className="timeframes">
              {['1m', '5m', '15m', '1h', '4h', '1D'].map((interval) => (
                <button
                  type="button"
                  className={timeframe === interval ? 'active' : ''}
                  aria-pressed={timeframe === interval}
                  key={interval}
                  onClick={() => setTimeframe(interval)}
                >
                  {interval}
                </button>
              ))}
            </div>
            <div className="chart-status">
              <span className={`chart-connection ${socketConnected ? 'connected' : ''}`}>
                <i aria-hidden="true" />
                {socketConnected ? 'LIVE' : 'POLLING'}
              </span>
              <small>
                {candles.isLoading
                  ? 'Loading'
                  : candles.isError
                    ? 'Unavailable'
                    : `${candles.data?.length || 0} bars`}
              </small>
            </div>
          </div>
          <div
            className={`chart-summary ${latestCandle && Number(latestCandle.close) >= Number(latestCandle.open) ? 'up' : 'down'}`}
            aria-label="Latest candle values"
          >
            {[
              ['O', latestCandle?.open, 'open'],
              ['H', latestCandle?.high, 'high'],
              ['L', latestCandle?.low, 'low'],
              ['C', latestCandle?.close, 'close'],
              ['VOL', latestCandle?.volume, 'volume'],
            ].map(([label, value, key]) => (
              <div className={`chart-stat chart-stat-${key}`} key={key}>
                <span>{label}</span>
                <strong>
                  {value == null
                    ? '—'
                    : `${formatDecimal(value, 8)}${key === 'volume' && selectedPair?.baseSymbol ? ` ${selectedPair.baseSymbol}` : ''}`}
                </strong>
              </div>
            ))}
            <span className="chart-data-source">Executed trades</span>
          </div>
          <div className="chart-wrap" ref={chartRef}>
            {candles.isLoading ? (
              <div className="chart-empty" role="status">Loading candle history…</div>
            ) : candles.isError ? (
              <div className="chart-empty" role="alert">Unable to load candle history.</div>
            ) : !candles.data?.length ? (
              <div className="chart-empty" role="status">
                No executed trades for this pair and timeframe yet.
              </div>
            ) : null}
          </div>
        </section>

        <section className="panel order-panel">
          <div className="buy-sell-tabs">
            <button type="button" className={side === 'BUY' ? 'active buy' : ''} onClick={() => updateSide('BUY')}>Buy</button>
            <button type="button" className={side === 'SELL' ? 'active sell' : ''} onClick={() => updateSide('SELL')}>Sell</button>
          </div>
          <div className="order-type-tabs">
            {['LIMIT', 'MARKET'].map((type) => (
              <button
                type="button"
                className={orderType === type ? 'active' : ''}
                key={type}
                onClick={() => updateOrderType(type)}
              >
                {type}
              </button>
            ))}
          </div>
          <form className="order-form" onSubmit={reviewOrder} noValidate>
            {orderType === 'LIMIT' && (
              <label>
                <RequiredLabel>Price</RequiredLabel>
                <input
                  type="text"
                  inputMode="decimal"
                  value={price}
                  onChange={updatePrice}
                  onBlur={() => validateFieldOnBlur('price')}
                  required
                  placeholder="0.00"
                  aria-invalid={Boolean(fieldErrors.price)}
                  aria-describedby={fieldErrors.price ? 'order-price-error' : undefined}
                />
                <FieldError id="order-price-error" message={fieldErrors.price} />
              </label>
            )}
            <label>
              <RequiredLabel>Quantity</RequiredLabel>
              <input
                type="text"
                inputMode="decimal"
                value={quantity}
                onChange={updateQuantity}
                onBlur={() => validateFieldOnBlur('quantity')}
                placeholder="0.00000000"
                required
                aria-invalid={Boolean(fieldErrors.quantity)}
                aria-describedby={fieldErrors.quantity ? 'order-quantity-error' : undefined}
              />
              <FieldError id="order-quantity-error" message={fieldErrors.quantity} />
            </label>
            <div className="available-row">
              <span>Available</span>
              <strong>{pairWallet ? `${formatDecimal(pairWallet.availableBalance, pairWallet.decimals)} ${pairWallet.symbol}` : '—'}</strong>
            </div>
            {selectedPair && (
              <div className="order-limits">
                <span>Min. quantity {selectedPair.minimumOrderQuantity}</span>
                <span>Min. value {selectedPair.minimumOrderValue}</span>
              </div>
            )}
            <button
              className={`button full order-submit ${side === 'BUY' ? 'buy' : 'sell'}`}
              type="submit"
              disabled={placeOrder.isPending || !selectedPair || pairs.isLoading || pair.isLoading || wallets.isLoading}
            >
              {placeOrder.isPending ? 'Submitting...' : `${side === 'BUY' ? 'Buy' : 'Sell'} ${selectedPair?.baseSymbol || ''}`}
            </button>
          </form>
        </section>

        <section className="panel book-panel">
          <div className="panel-heading"><div><span className="eyebrow">LIQUIDITY</span><h2>Order book</h2></div></div>
          {orderBook.isLoading ? <Skeleton rows={6} /> : orderBook.isError ? <ErrorState /> : (
            <div className="order-book">
              <div className="book-header"><span>Price</span><span>Qty</span><span>Orders</span></div>
              {orderBook.data?.data?.bids?.map((bid) => <div className="book-row ask" key={`b-${bid.price}`}><span>{formatDecimal(bid.price, 8)}</span><span>{formatDecimal(bid.quantity, 8)}</span><span>{bid.orders}</span></div>)}
              <div className="book-mid">{ticker.data?.lastPrice == null ? '—' : formatDecimal(ticker.data.lastPrice, 8)}</div>
              {orderBook.data?.data?.asks?.map((ask) => <div className="book-row bid" key={`a-${ask.price}`}><span>{formatDecimal(ask.price, 8)}</span><span>{formatDecimal(ask.quantity, 8)}</span><span>{ask.orders}</span></div>)}
              {!orderBook.data?.data?.bids?.length && !orderBook.data?.data?.asks?.length && <EmptyState title="No open liquidity" detail="Real orders appear here as they enter the book." />}
            </div>
          )}
        </section>

        <section className="panel trades-panel">
          <div className="panel-heading"><div><span className="eyebrow">MATCHES</span><h2>Recent trades</h2></div></div>
          {recentTrades.isLoading ? <Skeleton rows={5} /> : recentTrades.isError ? <ErrorState /> : recentTrades.data?.data?.trades?.length ? (
            <div className="recent-trades">
              {recentTrades.data.data.trades.map((trade) => (
                <div className="trade-row" key={trade.id}>
                  <strong>{formatDecimal(trade.price, 8)}</strong>
                  <span>{formatDecimal(trade.quantity, 8)}</span>
                  <small>{formatDate(trade.executedAt)}</small>
                </div>
              ))}
            </div>
          ) : <EmptyState title="No recent trades" detail="Executed matches from the exchange will appear here." />}
        </section>
      </div>

      <section className="panel terminal-orders">
        <div className="tabs"><button className="active" type="button">Open orders</button></div>
        {openOrders.isLoading ? <Skeleton rows={4} /> : openOrders.isError ? <ErrorState /> : openOrders.data?.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Pair</th><th>Side</th><th>Type</th><th>Price</th><th>Quantity</th><th>Filled</th><th>Status</th></tr></thead>
              <tbody>
                {openOrders.data.map((order) => (
                  <tr key={order.id}>
                    <td><strong>{order.symbol}</strong></td>
                    <td className={order.side === 'BUY' ? 'positive-text' : 'negative-text'}>{order.side}</td>
                    <td>{order.orderType}</td>
                    <td>{order.price == null ? 'Market' : formatDecimal(order.price, 18)}</td>
                    <td>{formatDecimal(order.quantity, 18)}</td>
                    <td>{formatDecimal(order.filledQuantity, 18)}</td>
                    <td><StatusBadge status={order.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState title="No open orders" detail="Your active spot orders appear here." />}
      </section>

      <ConfirmDialog
        open={confirmOpen}
        title={`Confirm ${side.toLowerCase()} order`}
        description={`${side} ${quantity || '0'} ${selectedPair?.baseSymbol || ''}${orderType === 'LIMIT' ? ` at ${price || '0'} ${selectedPair?.quoteSymbol || ''}` : ' at the best available market price'}.`}
        confirmLabel={`Place ${side.toLowerCase()} order`}
        danger={side === 'SELL'}
        loading={placeOrder.isPending}
        onConfirm={confirmOrder}
        onClose={() => setConfirmOpen(false)}
      />
    </div>
  )
}
