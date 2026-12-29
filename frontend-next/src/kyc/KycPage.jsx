"use client"

import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import Link from 'next/link'
import { kycApi } from '../lib/services'
import { formatDate } from '../lib/format'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'

const kycFields = ['fullName', 'dateOfBirth', 'country', 'documentType', 'documentNumber']
const backendFieldNames = new Set(kycFields)

const validateField = (field, values) => {
  const value = values[field] || ''
  const trimmedValue = value.trim()

  switch (field) {
    case 'fullName':
      if (!trimmedValue) return 'Full legal name is required'
      if (trimmedValue.length < 2) return 'Full legal name must be at least 2 characters'
      if (trimmedValue.length > 150) return 'Full legal name must be 150 characters or fewer'
      return ''
    case 'dateOfBirth': {
      if (!value) return 'Date of birth is required'
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Enter a valid date'
      const parsedDate = new Date(`${value}T00:00:00.000Z`)
      if (
        Number.isNaN(parsedDate.getTime())
        || parsedDate.toISOString().slice(0, 10) !== value
      ) {
        return 'Enter a valid date'
      }
      const today = new Date()
      const todayDate = [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, '0'),
        String(today.getDate()).padStart(2, '0'),
      ].join('-')
      if (value > todayDate) return 'Date of birth cannot be in the future'
      return ''
    }
    case 'country':
      if (!trimmedValue) return 'Country is required'
      if (trimmedValue.length < 2) return 'Country must be at least 2 characters'
      if (trimmedValue.length > 100) return 'Country must be 100 characters or fewer'
      return ''
    case 'documentType':
      if (!trimmedValue) return 'Document type is required'
      if (trimmedValue.length < 2) return 'Select a valid document type'
      if (trimmedValue.length > 50) return 'Document type must be 50 characters or fewer'
      return ''
    case 'documentNumber':
      if (!trimmedValue) return 'Document ID number is required'
      if (trimmedValue.length > 100) return 'Document number must be 100 characters or fewer'
      return ''
    default:
      return ''
  }
}

const validateFields = (values) => kycFields.reduce((errors, field) => {
  const message = validateField(field, values)
  if (message) errors[field] = message
  return errors
}, {})

const getBackendFieldErrors = (error) => {
  const issues = error.response?.data?.errors
  if (!Array.isArray(issues)) return {}

  return issues.reduce((fieldErrors, issue) => {
    if (backendFieldNames.has(issue?.field) && typeof issue?.message === 'string') {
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
  return 'Unable to submit KYC'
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

export default function KycPage() {
  const [form, setForm] = useState({
    fullName: '',
    dateOfBirth: '',
    country: '',
    documentType: '',
    documentNumber: '',
  })
  const [fieldErrors, setFieldErrors] = useState({})
  const [touched, setTouched] = useState({})
  const submitting = useRef(false)
  const queryClient = useQueryClient()
  const status = useQuery({
    queryKey: ['kyc-status'],
    queryFn: async () => (await kycApi.status()).data.data,
    refetchInterval: (query) => query.state.data?.kycStatus === 'PENDING' ? 10000 : false,
  })

  const submit = useMutation({
    mutationFn: (data) => kycApi.submit(data),
    onSuccess: (response) => {
      toast.success(response.data?.message || 'KYC submitted')
      queryClient.invalidateQueries({ queryKey: ['kyc-status'] })
    },
    onError: (error) => {
      const backendFieldErrors = getBackendFieldErrors(error)
      if (Object.keys(backendFieldErrors).length > 0) {
        setFieldErrors(backendFieldErrors)
      } else {
        toast.error(getResponseErrorMessage(error))
      }
    },
    onSettled: () => {
      submitting.current = false
    },
  })

  const update = (event) => {
    const { name, value } = event.target
    const nextForm = { ...form, [name]: value }
    setForm(nextForm)
    setFieldErrors((current) => {
      if (!touched[name] && !current[name]) return current
      const message = validateField(name, nextForm)
      if (message === current[name]) return current
      const next = { ...current }
      if (message) next[name] = message
      else delete next[name]
      return next
    })
  }

  const validateFieldOnBlur = (field) => {
    setTouched((current) => ({ ...current, [field]: true }))
    setFieldErrors((current) => {
      const message = validateField(field, form)
      if (message === current[field]) return current
      const next = { ...current }
      if (message) next[field] = message
      else delete next[field]
      return next
    })
  }

  const submitForm = (event) => {
    event.preventDefault()
    if (submit.isPending || submitting.current) return

    setTouched(Object.fromEntries(kycFields.map((field) => [field, true])))
    const validationErrors = validateFields(form)
    setFieldErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) return

    submitting.current = true
    submit.mutate({
      ...form,
      fullName: form.fullName.trim(),
      dateOfBirth: form.dateOfBirth || undefined,
      country: form.country.trim(),
      documentType: form.documentType.trim(),
      documentNumber: form.documentNumber.trim() || undefined,
    })
  }

  const kycStatus = status.data?.kycStatus
  const submitted = ['PENDING', 'APPROVED'].includes(kycStatus)

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">IDENTITY</span><h1>KYC verification</h1></div>
        {kycStatus && <StatusBadge status={kycStatus} />}
      </div>
      {status.isLoading ? <Skeleton rows={5} /> : status.isError ? <ErrorState /> : (
        <div className="content-grid kyc-grid">
          <section className="panel">
            <div className="panel-heading">
              <div><span className="eyebrow">APPLICATION</span><h2>Personal information</h2></div>
            </div>
            {submitted ? (
              <div className="kyc-state">
                <div className={`kyc-state-mark ${kycStatus === 'APPROVED' ? 'approved' : ''}`}>
                  {kycStatus === 'APPROVED' ? '✓' : '…'}
                </div>
                <strong>{kycStatus === 'APPROVED' ? 'Verification approved' : 'Review in progress'}</strong>
                <p>
                  {kycStatus === 'APPROVED'
                    ? 'Your identity record is approved.'
                    : 'Your submitted identity record is awaiting administrator review.'}
                </p>
                {status.data.latestRecord?.rejectionReason && (
                  <div className="notice negative">
                    Rejection reason: {status.data.latestRecord.rejectionReason}
                  </div>
                )}
                {status.data.latestRecord && (
                  <small>Submitted {formatDate(status.data.latestRecord.createdAt)}</small>
                )}
              </div>
            ) : (
              <form className="form-stack" onSubmit={submitForm} noValidate>
                {kycStatus === 'REJECTED' && status.data.latestRecord?.rejectionReason && (
                  <div className="notice negative">
                    Previous submission rejected: {status.data.latestRecord.rejectionReason}
                    <br />Submit updated information for another review.
                  </div>
                )}
                <label>
                  <RequiredLabel>Full legal name</RequiredLabel>
                  <input
                    name="fullName"
                    value={form.fullName}
                    onChange={update}
                    onBlur={() => validateFieldOnBlur('fullName')}
                    required
                    minLength={2}
                    maxLength={150}
                    aria-invalid={Boolean(fieldErrors.fullName)}
                    aria-describedby={fieldErrors.fullName ? 'kyc-full-name-error' : undefined}
                  />
                  <FieldError id="kyc-full-name-error" message={fieldErrors.fullName} />
                </label>
                <div className="field-grid">
                  <label>
                    <RequiredLabel>Date of birth</RequiredLabel>
                    <input
                      name="dateOfBirth"
                      type="date"
                      value={form.dateOfBirth}
                      onChange={update}
                      onBlur={() => validateFieldOnBlur('dateOfBirth')}
                      required
                      aria-invalid={Boolean(fieldErrors.dateOfBirth)}
                      aria-describedby={fieldErrors.dateOfBirth ? 'kyc-date-of-birth-error' : undefined}
                    />
                    <FieldError id="kyc-date-of-birth-error" message={fieldErrors.dateOfBirth} />
                  </label>
                  <label>
                    <RequiredLabel>Country</RequiredLabel>
                    <input
                      name="country"
                      value={form.country}
                      onChange={update}
                      onBlur={() => validateFieldOnBlur('country')}
                      required
                      minLength={2}
                      maxLength={100}
                      aria-invalid={Boolean(fieldErrors.country)}
                      aria-describedby={fieldErrors.country ? 'kyc-country-error' : undefined}
                    />
                    <FieldError id="kyc-country-error" message={fieldErrors.country} />
                  </label>
                </div>
                <label>
                  <RequiredLabel>Document type</RequiredLabel>
                  <select
                    name="documentType"
                    value={form.documentType}
                    onChange={update}
                    onBlur={() => validateFieldOnBlur('documentType')}
                    required
                    aria-invalid={Boolean(fieldErrors.documentType)}
                    aria-describedby={fieldErrors.documentType ? 'kyc-document-type-error' : undefined}
                  >
                    <option value="">Select document</option>
                    <option value="PASSPORT">Passport</option>
                    <option value="NATIONAL_ID">National ID</option>
                    <option value="DRIVERS_LICENSE">Driver’s license</option>
                  </select>
                  <FieldError id="kyc-document-type-error" message={fieldErrors.documentType} />
                </label>
                <label>
                  <RequiredLabel>Document ID number</RequiredLabel>
                  <input
                    name="documentNumber"
                    value={form.documentNumber}
                    onChange={update}
                    onBlur={() => validateFieldOnBlur('documentNumber')}
                    required
                    maxLength={100}
                    aria-invalid={Boolean(fieldErrors.documentNumber)}
                    aria-describedby={fieldErrors.documentNumber ? 'kyc-document-number-error' : undefined}
                  />
                  <FieldError id="kyc-document-number-error" message={fieldErrors.documentNumber} />
                </label>

                {/* <div className="notice">
                  Direct document uploads are not available in the current backend. The API only accepts document URLs.
                  Do not enter non-public or unverified document links.
                </div> */}

                <button className="button primary full" type="submit" disabled={submit.isPending}>
                  {submit.isPending ? 'Submitting...' : 'Submit for review'}
                </button>
              </form>
            )}
          </section>

          <section className="panel">
            <div className="panel-heading"><div><span className="eyebrow">STATUS</span><h2>Latest record</h2></div></div>
            {status.data?.latestRecord ? (
              <div className="detail-list">
                <div><span>Name</span><strong>{status.data.latestRecord.fullName}</strong></div>
                <div><span>Country</span><strong>{status.data.latestRecord.country}</strong></div>
                <div><span>Document</span><strong>{status.data.latestRecord.documentType}</strong></div>
                <div><span>Status</span><StatusBadge status={status.data.latestRecord.status} /></div>
                <div><span>Reviewed</span><strong>{formatDate(status.data.latestRecord.reviewedAt)}</strong></div>
              </div>
            ) : <EmptyState title="No KYC record" detail="Submit an application to begin verification." />}
            {kycStatus === 'APPROVED' && (
              <div className="kyc-continue">
                <p>KYC approved. Wallet, deposits, withdrawals, and trading are now available.</p>
                <Link className="button primary" href="/dashboard">Continue to dashboard</Link>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
