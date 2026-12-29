"use client"

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import Decimal from 'decimal.js'
import { adminApi, marketApi } from '../lib/services'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'

const initialPairForm = {
  symbol: '',
  baseAssetId: '',
  quoteAssetId: '',
  pricePrecision: '8',
  quantityPrecision: '8',
  minimumOrderQuantity: '',
  minimumOrderValue: '',
  isActive: true,
}

const FieldError = ({ children }) => children ? <small className="field-error">{children}</small> : null

export default function AdminAssetsPage() {
  const [assetForm, setAssetForm] = useState({ symbol: '', name: '', assetType: 'CRYPTO', decimals: 8, isActive: true })
  const [pairForm, setPairForm] = useState(initialPairForm)
  const [pairErrors, setPairErrors] = useState({})
  const queryClient = useQueryClient()
  const assets = useQuery({ queryKey: ['assets'], queryFn: async () => (await marketApi.assets()).data.data.assets })
  const pairs = useQuery({ queryKey: ['pairs'], queryFn: async () => (await marketApi.pairs()).data.data.pairs })

  const assetMutation = useMutation({
    mutationFn: (data) => adminApi.createAsset(data),
    onSuccess: () => {
      toast.success('Asset created')
      setAssetForm({ symbol: '', name: '', assetType: 'CRYPTO', decimals: 8, isActive: true })
      queryClient.invalidateQueries({ queryKey: ['assets'] })
    },
    onError: (error) => toast.error(error.response?.data?.message || 'Unable to create asset'),
  })
  const pairMutation = useMutation({
    mutationFn: (data) => adminApi.createPair(data),
    onSuccess: () => {
      toast.success('Trading pair created')
      setPairForm(initialPairForm)
      setPairErrors({})
      queryClient.invalidateQueries({ queryKey: ['pairs'] })
    },
    onError: (error) => toast.error(error.response?.data?.message || 'Unable to create trading pair'),
  })

  const updatePairField = (field, value) => {
    setPairForm((current) => ({ ...current, [field]: value }))
    setPairErrors((current) => ({ ...current, [field]: '' }))
  }

  const submitPair = (event) => {
    event.preventDefault()
    const errors = {}
    const symbol = pairForm.symbol.trim().toUpperCase()
    const minimumOrderQuantity = pairForm.minimumOrderQuantity.trim()
    const minimumOrderValue = pairForm.minimumOrderValue.trim()
    const isPositiveDecimal = (value) => {
      try {
        const decimal = new Decimal(value)
        return decimal.isFinite() && decimal.gt(0)
      } catch {
        return false
      }
    }
    const isValidPrecision = (value) =>
      /^\d+$/.test(String(value)) &&
      Number.isSafeInteger(Number(value)) &&
      Number(value) <= 30

    if (!symbol) errors.symbol = 'Symbol is required'
    if (!pairForm.baseAssetId) errors.baseAssetId = 'Select a base asset'
    if (!pairForm.quoteAssetId) errors.quoteAssetId = 'Select a quote asset'
    if (pairForm.baseAssetId && pairForm.baseAssetId === pairForm.quoteAssetId) {
      errors.quoteAssetId = 'Base and quote assets must be different'
    }
    if (!isPositiveDecimal(minimumOrderQuantity)) {
      errors.minimumOrderQuantity = 'Enter a value greater than zero'
    }
    if (!isPositiveDecimal(minimumOrderValue)) {
      errors.minimumOrderValue = 'Enter a value greater than zero'
    }
    if (!isValidPrecision(pairForm.pricePrecision)) {
      errors.pricePrecision = 'Enter a whole number from 0 to 30'
    }
    if (!isValidPrecision(pairForm.quantityPrecision)) {
      errors.quantityPrecision = 'Enter a whole number from 0 to 30'
    }

    const duplicateSymbol = pairs.data?.some(
      (pair) => pair.symbol.toUpperCase() === symbol,
    )
    const duplicateAssets = pairs.data?.some(
      (pair) =>
        pair.baseAssetId === pairForm.baseAssetId &&
        pair.quoteAssetId === pairForm.quoteAssetId,
    )
    if (duplicateSymbol) errors.symbol = 'A trading pair with this symbol already exists'
    if (duplicateAssets) errors.quoteAssetId = 'This base/quote pair already exists'

    setPairErrors(errors)
    if (Object.keys(errors).length) return

    pairMutation.mutate({
      ...pairForm,
      symbol,
      pricePrecision: Number(pairForm.pricePrecision),
      quantityPrecision: Number(pairForm.quantityPrecision),
      minimumOrderQuantity: new Decimal(minimumOrderQuantity).toFixed(),
      minimumOrderValue: new Decimal(minimumOrderValue).toFixed(),
    })
  }

  return (
    <div className="page-stack">
      <div className="page-heading"><div><span className="eyebrow">MARKET CONTROL</span><h1>Assets & pairs</h1></div></div>
      <div className="content-grid admin-assets-grid">
        <section className="panel">
          <div className="panel-heading"><div><span className="eyebrow">NEW</span><h2>Create asset</h2></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); assetMutation.mutate(assetForm) }}>
            <label>Symbol<input value={assetForm.symbol} onChange={(e) => setAssetForm({ ...assetForm, symbol: e.target.value.toUpperCase() })} required maxLength={20} /></label>
            <label>Name<input value={assetForm.name} onChange={(e) => setAssetForm({ ...assetForm, name: e.target.value })} required maxLength={100} /></label>
            <label>Decimals<input type="number" min="0" max="30" value={assetForm.decimals} onChange={(e) => setAssetForm({ ...assetForm, decimals: Number(e.target.value) })} /></label>
            <label className="check-row"><input type="checkbox" checked={assetForm.isActive} onChange={(e) => setAssetForm({ ...assetForm, isActive: e.target.checked })} />Active</label>
            <button className="button primary" type="submit" disabled={assetMutation.isPending}>Create asset</button>
          </form>
        </section>
        <section className="panel">
          <div className="panel-heading"><div><span className="eyebrow">NEW</span><h2>Create pair</h2></div></div>
          <form className="form-stack" onSubmit={submitPair} noValidate>
            <label>
              Symbol
              <input aria-invalid={Boolean(pairErrors.symbol)} value={pairForm.symbol} onChange={(e) => updatePairField('symbol', e.target.value.toUpperCase())} maxLength={40} placeholder="BTCUSDT" />
              <FieldError>{pairErrors.symbol}</FieldError>
            </label>
            <label>
              Base asset
              <select aria-invalid={Boolean(pairErrors.baseAssetId)} value={pairForm.baseAssetId} onChange={(e) => updatePairField('baseAssetId', e.target.value)}>
                <option value="">Select base</option>
                {assets.data?.map((asset) => <option value={asset.id} key={asset.id}>{asset.symbol}</option>)}
              </select>
              <FieldError>{pairErrors.baseAssetId}</FieldError>
            </label>
            <label>
              Quote asset
              <select aria-invalid={Boolean(pairErrors.quoteAssetId)} value={pairForm.quoteAssetId} onChange={(e) => updatePairField('quoteAssetId', e.target.value)}>
                <option value="">Select quote</option>
                {assets.data?.map((asset) => <option value={asset.id} key={asset.id}>{asset.symbol}</option>)}
              </select>
              <FieldError>{pairErrors.quoteAssetId}</FieldError>
            </label>
            <div className="field-grid">
              <label>
                Minimum order quantity
                <input aria-invalid={Boolean(pairErrors.minimumOrderQuantity)} type="text" inputMode="decimal" value={pairForm.minimumOrderQuantity} onChange={(e) => updatePairField('minimumOrderQuantity', e.target.value)} placeholder="0.001" />
                <FieldError>{pairErrors.minimumOrderQuantity}</FieldError>
              </label>
              <label>
                Minimum order value
                <input aria-invalid={Boolean(pairErrors.minimumOrderValue)} type="text" inputMode="decimal" value={pairForm.minimumOrderValue} onChange={(e) => updatePairField('minimumOrderValue', e.target.value)} placeholder="10.00" />
                <FieldError>{pairErrors.minimumOrderValue}</FieldError>
              </label>
              <label>
                Price precision
                <input aria-invalid={Boolean(pairErrors.pricePrecision)} type="number" min="0" max="30" step="1" value={pairForm.pricePrecision} onChange={(e) => updatePairField('pricePrecision', e.target.value)} placeholder="8" />
                <FieldError>{pairErrors.pricePrecision}</FieldError>
              </label>
              <label>
                Quantity precision
                <input aria-invalid={Boolean(pairErrors.quantityPrecision)} type="number" min="0" max="30" step="1" value={pairForm.quantityPrecision} onChange={(e) => updatePairField('quantityPrecision', e.target.value)} placeholder="8" />
                <FieldError>{pairErrors.quantityPrecision}</FieldError>
              </label>
            </div>
            <label className="check-row"><input type="checkbox" checked={pairForm.isActive} onChange={(e) => setPairForm({ ...pairForm, isActive: e.target.checked })} />Active</label>
            <button className="button primary" type="submit" disabled={pairMutation.isPending}>
              {pairMutation.isPending ? 'Creating pair…' : 'Create pair'}
            </button>
          </form>
        </section>
      </div>

      <section className="panel">
        <div className="panel-heading"><div><span className="eyebrow">ACTIVE CONFIGURATION</span><h2>Trading pairs</h2></div></div>
        {pairs.isLoading ? <Skeleton rows={5} /> : pairs.isError ? <ErrorState /> : pairs.data?.length ? (
          <div className="table-wrap"><table><thead><tr><th>Pair</th><th>Minimum quantity</th><th>Minimum value</th><th>Status</th></tr></thead><tbody>{pairs.data.map((pair) => <tr key={pair.id}><td><strong>{pair.baseSymbol}/{pair.quoteSymbol}</strong></td><td>{pair.minimumOrderQuantity}</td><td>{pair.minimumOrderValue}</td><td><StatusBadge status={pair.isActive ? 'ACTIVE' : 'INACTIVE'} /></td></tr>)}</tbody></table></div>
        ) : <EmptyState title="No trading pairs" />}
      </section>
    </div>
  )
}
