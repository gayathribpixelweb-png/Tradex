"use client"

import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import Decimal from 'decimal.js'
import { depositApi, marketApi } from '../lib/services'
import { formatDecimal, formatDate } from '../lib/format'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'

const amountPattern = /^(?:\d+(?:\.\d*)?|\.\d+)$/
const formFields = ['assetId', 'amount']

const validateAmount = (value, asset, depositNetwork) => {
  const normalizedAmount = value.trim()
  if (!normalizedAmount) return 'Amount is required'
  if (normalizedAmount.length > 100) return 'Amount must be 100 characters or fewer'
  if (!amountPattern.test(normalizedAmount)) return 'Enter a valid positive amount'

  let parsedAmount
  try {
    parsedAmount = new Decimal(normalizedAmount)
  } catch {
    return 'Enter a valid positive amount'
  }
  if (!parsedAmount.isFinite() || !parsedAmount.gt(0)) return 'Amount must be greater than zero'

  const decimalPlaces = normalizedAmount.split('.')[1]?.length || 0
  if (
    Number.isInteger(asset?.decimals)
    && asset.decimals >= 0
    && decimalPlaces > asset.decimals
  ) {
    return `Amount can have at most ${asset.decimals} decimal places`
  }

  if (depositNetwork?.minimumDeposit != null && depositNetwork.minimumDeposit !== '') {
    try {
      const minimumDeposit = new Decimal(String(depositNetwork.minimumDeposit))
      if (!minimumDeposit.isFinite() || minimumDeposit.lt(0)) {
        return 'Unable to verify the minimum deposit for this asset'
      }
      if (parsedAmount.lt(minimumDeposit)) {
        return `Minimum deposit is ${depositNetwork.minimumDeposit}`
      }
    } catch {
      return 'Unable to verify the minimum deposit for this asset'
    }
  }

  return ''
}

const getBackendFieldErrors = (error) => {
  const issues = error.response?.data?.errors
  if (!Array.isArray(issues)) return {}

  return issues.reduce((fieldErrors, issue) => {
    const field = issue?.field === 'assetId' ? 'assetId' : issue?.field
    if (formFields.includes(field) && typeof issue?.message === 'string') {
      fieldErrors[field] = fieldErrors[field]
        ? `${fieldErrors[field]} ${issue.message}`
        : issue.message
    }
    return fieldErrors
  }, {})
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
  return 'Unable to request deposit'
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

export default function DepositPage() {
  const [assetIdentifier, setAssetIdentifier] = useState('')
  const [amount, setAmount] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [touched, setTouched] = useState({})
  const idempotencyKey = useRef(null)
  const submitting = useRef(false)
  const queryClient = useQueryClient()
  const getIdempotencyKey = () => {
    if (!idempotencyKey.current) idempotencyKey.current = crypto.randomUUID()
    return idempotencyKey.current
  }

  const assets = useQuery({
    queryKey: ['assets'],
    queryFn: async () => (await marketApi.assets()).data.data.assets,
  })
  const deposits = useQuery({
    queryKey: ['deposits'],
    queryFn: async () => (await depositApi.list()).data.data.deposits,
  })
  const assetNetworks = useQuery({
    queryKey: ['asset-networks', assetIdentifier],
    queryFn: async () => (await marketApi.assetNetworks(assetIdentifier)).data.data.networks,
    enabled: Boolean(assetIdentifier),
  })

  const selectedAsset = assets.data?.find((asset) => asset.id === assetIdentifier)
  const availableDepositNetworks = (assetNetworks.data || []).filter(
    (network) => network.depositEnabled && network.networkActive,
  )
  const depositNetwork = availableDepositNetworks.find(
    (network) => network.networkCode === `${selectedAsset?.symbol?.toUpperCase()}_SIM`,
  ) || availableDepositNetworks[0]

  const validateAsset = (value) => {
    if (!value) return 'Asset is required'
    const asset = assets.data?.find((item) => item.id === value)
    if (!asset || !asset.isActive) return 'Select an available asset'
    if (value === assetIdentifier && assetNetworks.isError) {
      return 'Unable to verify deposit availability for this asset'
    }
    if (value === assetIdentifier && assetNetworks.isSuccess && !depositNetwork) {
      return 'No deposit option is available for this asset'
    }
    return ''
  }

  const submit = useMutation({
    mutationFn: (data) => depositApi.request(data),
    onSuccess: (response) => {
      const deposit = response.data.data.deposit
      toast.success(`Simulated deposit ${deposit.status.toLowerCase()}`)
      idempotencyKey.current = null
      setAmount('')
      setFieldErrors({})
      setTouched({})
      queryClient.invalidateQueries({ queryKey: ['deposits'] })
      queryClient.invalidateQueries({ queryKey: ['wallets'] })
    },
    onError: (error) => {
      const backendFieldErrors = getBackendFieldErrors(error)
      if (Object.keys(backendFieldErrors).length > 0) {
        setFieldErrors(backendFieldErrors)
        const message = error.response?.data?.message
        if (typeof message === 'string' && message.trim()) toast.error(message)
      } else {
        toast.error(getResponseErrorMessage(error))
      }
    },
    onSettled: () => {
      submitting.current = false
    },
  })

  const updateAsset = (event) => {
    const nextAssetIdentifier = event.target.value
    const nextAsset = assets.data?.find((asset) => asset.id === nextAssetIdentifier)
    setAssetIdentifier(nextAssetIdentifier)
    setFieldErrors((current) => {
      const next = { ...current }
      let changed = false

      if (touched.assetId || current.assetId) {
        const assetMessage = !nextAssetIdentifier
          ? 'Asset is required'
          : !nextAsset || !nextAsset.isActive
            ? 'Select an available asset'
            : ''
        if (assetMessage) next.assetId = assetMessage
        else delete next.assetId
        changed = true
      }

      if (touched.amount || current.amount) {
        const amountMessage = validateAmount(amount, nextAsset, undefined)
        if (amountMessage) next.amount = amountMessage
        else delete next.amount
        changed = true
      }
      return changed ? next : current
    })
  }

  const updateAmount = (event) => {
    const nextAmount = event.target.value
    setAmount(nextAmount)
    setFieldErrors((current) => {
      if (!touched.amount && !current.amount) return current
      const message = validateAmount(nextAmount, selectedAsset, depositNetwork)
      if (message === current.amount) return current
      const next = { ...current }
      if (message) next.amount = message
      else delete next.amount
      return next
    })
  }

  const validateFieldOnBlur = (field) => {
    setTouched((current) => ({ ...current, [field]: true }))
    const message = field === 'assetId'
      ? validateAsset(assetIdentifier)
      : validateAmount(amount, selectedAsset, depositNetwork)
    setFieldErrors((current) => {
      if (message === current[field]) return current
      const next = { ...current }
      if (message) next[field] = message
      else delete next[field]
      return next
    })
  }

  const createRequest = (event) => {
    event.preventDefault()
    if (submit.isPending || submitting.current) return

    setTouched(Object.fromEntries(formFields.map((field) => [field, true])))
    const validationErrors = {
      assetId: validateAsset(assetIdentifier),
      amount: validateAmount(amount, selectedAsset, depositNetwork),
    }
    if (!validationErrors.assetId) delete validationErrors.assetId
    if (!validationErrors.amount) delete validationErrors.amount
    setFieldErrors(validationErrors)
    if (assetNetworks.isLoading && assetIdentifier) return
    if (Object.keys(validationErrors).length > 0) return

    submitting.current = true
    submit.mutate({
      assetId: assetIdentifier,
      amount: amount.trim(),
      idempotencyKey: getIdempotencyKey(),
    })
  }

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">FUNDING</span><h1>Deposit</h1></div>
      </div>
      <div className="notice">
        <strong>DEMO / SIMULATED TRANSACTION.</strong> Deposits add simulated balance immediately after validation. No network selection, blockchain transaction, or real funds are involved.
      </div>
      <div className="content-grid deposit-grid">
        <section className="panel">
          <div className="panel-heading">
            <div><span className="eyebrow">REQUEST</span><h2>Fund an asset</h2></div>
          </div>
          <form className="form-stack" onSubmit={createRequest} noValidate>
            <label>
              <RequiredLabel>Asset</RequiredLabel>
              <select
                value={assetIdentifier}
                onChange={updateAsset}
                onBlur={() => validateFieldOnBlur('assetId')}
                required
                aria-invalid={Boolean(fieldErrors.assetId)}
                aria-describedby={fieldErrors.assetId ? 'deposit-asset-error' : undefined}
              >
                <option value="">Select asset</option>
                {assets.data?.map((asset) => (
                  <option value={asset.id} key={asset.id}>{asset.symbol} — {asset.name}</option>
                ))}
              </select>
              <FieldError id="deposit-asset-error" message={fieldErrors.assetId} />
            </label>
            <label>
              <RequiredLabel>Simulated amount</RequiredLabel>
              <input
                type="text"
                inputMode="decimal"
                maxLength={100}
                value={amount}
                onChange={updateAmount}
                onBlur={() => validateFieldOnBlur('amount')}
                required
                placeholder="0.00000000"
                aria-invalid={Boolean(fieldErrors.amount)}
                aria-describedby={fieldErrors.amount ? 'deposit-amount-error' : undefined}
              />
              <FieldError id="deposit-amount-error" message={fieldErrors.amount} />
            </label>
            <button className="button primary full" type="submit" disabled={submit.isPending || assetNetworks.isLoading}>
              {submit.isPending
                ? 'Crediting demo balance…'
                : assetNetworks.isLoading ? 'Checking asset requirements…' : 'Add simulated funds'}
            </button>
          </form>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div><span className="eyebrow">ACTIVITY</span><h2>Recent deposits</h2></div>
          </div>
          {deposits.isLoading ? <Skeleton rows={5} /> : deposits.isError ? <ErrorState /> : deposits.data?.length ? (
            <div className="history-list">
              {deposits.data.map((deposit) => (
                <article className="history-item" key={deposit.id}>
                  <div className="history-main">
                    <div className="asset-symbol small">{deposit.symbol?.slice(0, 2)}</div>
                    <div><strong>{deposit.symbol}</strong><span>SIMULATED TRANSACTION</span></div>
                  </div>
                  <div className="history-amount"><strong>{formatDecimal(deposit.amount, 18)}</strong><StatusBadge status={deposit.status} /></div>
                  <small>SIMULATED TRANSACTION · {formatDate(deposit.createdAt)}</small>
                </article>
              ))}
            </div>
          ) : <EmptyState title="No deposits" detail="Completed simulated deposits will appear here." />}
        </section>
      </div>
    </div>
  )
}
