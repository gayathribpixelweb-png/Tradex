"use client"

import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { marketApi, walletApi, withdrawalApi } from '../lib/services'
import { formatDecimal, formatDate } from '../lib/format'
import Decimal from 'decimal.js'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'
import ConfirmDialog from '../components/ConfirmDialog'

const amountPattern = /^(?:\d+(?:\.\d*)?|\.\d+)$/
const formFields = ['assetId', 'amount']
const withdrawalFee = new Decimal(0)

const validateAsset = (value, assets, wallets) => {
  if (!value) return 'Asset is required'
  const asset = assets?.find((item) => item.id === value)
  if (!asset || !asset.isActive) return 'Select an available asset'
  if (wallets && !wallets.some((item) => item.assetId === value)) {
    return 'No wallet is available for the selected asset'
  }
  return ''
}

const validateAmount = (value, asset, wallet) => {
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

  if (wallet) {
    try {
      const availableBalance = new Decimal(String(wallet.availableBalance))
      const totalDebit = parsedAmount.plus(withdrawalFee)
      if (!availableBalance.isFinite() || totalDebit.gt(availableBalance)) {
        return 'Total debit exceeds available balance'
      }
    } catch {
      return 'Unable to verify the available balance'
    }
  }

  return ''
}

const getTotalDebit = (value) => {
  const normalizedAmount = value.trim()
  if (!amountPattern.test(normalizedAmount)) return null
  try {
    const parsedAmount = new Decimal(normalizedAmount)
    return parsedAmount.isFinite() && parsedAmount.gt(0)
      ? parsedAmount.plus(withdrawalFee).toFixed()
      : null
  } catch {
    return null
  }
}

const getBackendFieldErrors = (error) => {
  const issues = error.response?.data?.errors
  if (!Array.isArray(issues)) return {}

  return issues.reduce((fieldErrors, issue) => {
    if (formFields.includes(issue?.field) && typeof issue?.message === 'string') {
      fieldErrors[issue.field] = fieldErrors[issue.field]
        ? `${fieldErrors[issue.field]} ${issue.message}`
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
  return 'Unable to submit withdrawal'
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

export default function WithdrawalPage() {
  const [assetIdentifier, setAssetIdentifier] = useState('')
  const [amount, setAmount] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [touched, setTouched] = useState({})
  const idempotencyKey = useRef(null)
  const submitting = useRef(false)
  const queryClient = useQueryClient()
  const getIdempotencyKey = () => {
    if (!idempotencyKey.current) idempotencyKey.current = crypto.randomUUID()
    return idempotencyKey.current
  }

  const assets = useQuery({ queryKey: ['assets'], queryFn: async () => (await marketApi.assets()).data.data.assets })
  const wallets = useQuery({ queryKey: ['wallets'], queryFn: async () => (await walletApi.list()).data.data.wallets })
  const withdrawals = useQuery({
    queryKey: ['withdrawals'],
    queryFn: async () => (await withdrawalApi.list()).data.data.withdrawals,
  })

  const selectedAsset = assets.data?.find((asset) => asset.id === assetIdentifier)
  const wallet = wallets.data?.find((item) => item.assetId === assetIdentifier)
  const totalDebit = getTotalDebit(amount)

  const submit = useMutation({
    mutationFn: (data) => withdrawalApi.request(data),
    onSuccess: (response) => {
      const withdrawal = response.data.data.withdrawal
      toast.success(`Simulated withdrawal ${withdrawal.status.toLowerCase()}`)
      idempotencyKey.current = null
      setConfirmOpen(false)
      setAmount('')
      setFieldErrors({})
      setTouched({})
      queryClient.invalidateQueries({ queryKey: ['withdrawals'] })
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
      setConfirmOpen(false)
    },
    onSettled: () => {
      submitting.current = false
    },
  })

  const updateAsset = (event) => {
    const nextAssetIdentifier = event.target.value
    const nextAsset = assets.data?.find((asset) => asset.id === nextAssetIdentifier)
    const nextWallet = wallets.data?.find((item) => item.assetId === nextAssetIdentifier)
    setAssetIdentifier(nextAssetIdentifier)
    setFieldErrors((current) => {
      const next = { ...current }
      let changed = false

      if (touched.assetId || current.assetId) {
        const assetMessage = validateAsset(nextAssetIdentifier, assets.data, wallets.data)
        if (assetMessage) next.assetId = assetMessage
        else delete next.assetId
        changed = true
      }

      if (touched.amount || current.amount) {
        const amountMessage = validateAmount(amount, nextAsset, nextWallet)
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
      const message = validateAmount(nextAmount, selectedAsset, wallet)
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
      ? validateAsset(assetIdentifier, assets.data, wallets.data)
      : validateAmount(amount, selectedAsset, wallet)
    setFieldErrors((current) => {
      if (message === current[field]) return current
      const next = { ...current }
      if (message) next[field] = message
      else delete next[field]
      return next
    })
  }

  const review = (event) => {
    event.preventDefault()
    if (submit.isPending || submitting.current || assets.isLoading || wallets.isLoading) return

    setTouched(Object.fromEntries(formFields.map((field) => [field, true])))
    if (wallets.isError) {
      setFieldErrors({ assetId: 'Unable to verify the available wallet balance' })
      return
    }

    const validationErrors = {
      assetId: validateAsset(assetIdentifier, assets.data, wallets.data),
      amount: validateAmount(amount, selectedAsset, wallet),
    }
    if (!validationErrors.assetId) delete validationErrors.assetId
    if (!validationErrors.amount) delete validationErrors.amount
    setFieldErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) return

    setConfirmOpen(true)
  }

  const confirm = () => {
    if (submit.isPending || submitting.current) return
    if (wallets.isLoading || wallets.isError) {
      setFieldErrors({ assetId: 'Unable to verify the available wallet balance' })
      setConfirmOpen(false)
      return
    }

    const validationErrors = {
      assetId: validateAsset(assetIdentifier, assets.data, wallets.data),
      amount: validateAmount(amount, selectedAsset, wallet),
    }
    if (!validationErrors.assetId) delete validationErrors.assetId
    if (!validationErrors.amount) delete validationErrors.amount
    setFieldErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) {
      setConfirmOpen(false)
      return
    }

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
        <div><span className="eyebrow">FUNDS OUT</span><h1>Withdrawal</h1></div>
      </div>
      <div className="notice">
        <strong>DEMO / SIMULATED TRANSACTION.</strong> Withdrawals have no network selection, destination address, or fee. The simulated amount is deducted immediately; no cryptocurrency is sent.
      </div>
      <div className="content-grid withdrawal-grid">
        <section className="panel">
          <div className="panel-heading">
            <div><span className="eyebrow">REQUEST</span><h2>Send assets</h2></div>
          </div>
          <form className="form-stack" onSubmit={review} noValidate>
            <label>
              <RequiredLabel>Asset</RequiredLabel>
              <select
                value={assetIdentifier}
                onChange={updateAsset}
                onBlur={() => validateFieldOnBlur('assetId')}
                required
                aria-invalid={Boolean(fieldErrors.assetId)}
                aria-describedby={fieldErrors.assetId ? 'withdrawal-asset-error' : undefined}
              >
                <option value="">Select asset</option>
                {assets.data?.map((asset) => <option value={asset.id} key={asset.id}>{asset.symbol} — {asset.name}</option>)}
              </select>
              <FieldError id="withdrawal-asset-error" message={fieldErrors.assetId} />
            </label>
            {wallet && (
              <div className="balance-callout">
                <span>Available {wallet.symbol}</span>
                <strong>{formatDecimal(wallet.availableBalance, wallet.decimals)}</strong>
              </div>
            )}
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
                aria-describedby={fieldErrors.amount ? 'withdrawal-amount-error' : undefined}
              />
              <FieldError id="withdrawal-amount-error" message={fieldErrors.amount} />
            </label>
            <div className="withdrawal-total">
              <span>Total debit · no demo fee</span>
              <strong>{totalDebit ? `${formatDecimal(totalDebit, 18)} ${selectedAsset?.symbol || ''}` : '—'}</strong>
            </div>
            <button className="button primary full" type="submit" disabled={submit.isPending || assets.isLoading || wallets.isLoading}>
              {submit.isPending ? 'Submitting...' : 'Review simulated withdrawal'}
            </button>
          </form>
        </section>

        <section className="panel">
          <div className="panel-heading"><div><span className="eyebrow">ACTIVITY</span><h2>Withdrawal history</h2></div></div>
          {withdrawals.isLoading ? <Skeleton rows={5} /> : withdrawals.isError ? <ErrorState /> : withdrawals.data?.length ? (
            <div className="history-list">
              {withdrawals.data.map((withdrawal) => (
                <article className="history-item" key={withdrawal.id}>
                  <div className="history-main">
                    <div className="asset-symbol small">{withdrawal.symbol?.slice(0, 2)}</div>
                    <div><strong>{withdrawal.symbol}</strong><span>SIMULATED TRANSACTION</span></div>
                  </div>
                  <div className="history-amount"><strong>{formatDecimal(withdrawal.amount, 18)}</strong><StatusBadge status={withdrawal.status} /></div>
                  {withdrawal.rejectionReason && <small>Reason: {withdrawal.rejectionReason}</small>}
                  <small>{formatDate(withdrawal.createdAt)}</small>
                </article>
              ))}
            </div>
          ) : <EmptyState title="No withdrawals" detail="Completed simulated withdrawals will appear here." />}
        </section>
      </div>
      <ConfirmDialog
        open={confirmOpen}
        title="Confirm simulated withdrawal"
        description={`Simulate a withdrawal of ${amount || '0'} ${selectedAsset?.symbol || ''}. This has no fee or destination and only deducts the demo balance; no cryptocurrency will be sent.`}
        confirmLabel="Confirm simulated withdrawal"
        danger
        loading={submit.isPending}
        onConfirm={confirm}
        onClose={() => setConfirmOpen(false)}
      />
    </div>
  )
}
