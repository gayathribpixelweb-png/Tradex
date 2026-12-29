"use client"

import { useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import toast from 'react-hot-toast'
import { Eye, EyeOff, LockKeyhole } from 'lucide-react'
import { useAuth } from '../context/authContextValue'

const loginFields = ['identifier', 'password']
const backendFieldNames = new Set(loginFields)
const emailPattern = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/

const validateField = (field, values) => {
  const value = values[field] || ''
  if (field === 'identifier') {
    const identifier = value.trim()
    if (!identifier) return 'Email or username is required'
    if (identifier.length > 254) return 'Email or username must be 254 characters or fewer'
    if (identifier.includes('@') && !emailPattern.test(identifier)) {
      return 'Enter a valid email address'
    }
    return ''
  }
  if (field === 'password' && !value) return 'Password is required'
  if (field === 'password' && value.length > 72) return 'Password must be 72 characters or fewer'
  return ''
}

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
  return 'Unable to sign in'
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

export default function LoginPage() {
  const [credentials, setCredentials] = useState({ identifier: '', password: '' })
  const [fieldErrors, setFieldErrors] = useState({})
  const [touched, setTouched] = useState({})
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const submitting = useRef(false)
  const { login } = useAuth()
  const router = useRouter()

  const update = (event) => {
    const { name, value } = event.target
    const nextCredentials = { ...credentials, [name]: value }
    setCredentials(nextCredentials)
    setFieldErrors((current) => {
      if (!touched[name] && !current[name]) return current
      const message = validateField(name, nextCredentials)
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
      const message = validateField(field, credentials)
      if (message === current[field]) return current
      const next = { ...current }
      if (message) next[field] = message
      else delete next[field]
      return next
    })
  }

  const submit = async (event) => {
    event.preventDefault()
    if (loading || submitting.current) return

    setTouched(Object.fromEntries(loginFields.map((field) => [field, true])))
    const validationErrors = Object.fromEntries(
      loginFields
        .map((field) => [field, validateField(field, credentials)])
        .filter(([, message]) => message),
    )
    setFieldErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) return

    submitting.current = true
    setLoading(true)
    try {
      const response = await login(credentials)
      const user = response.data?.data?.user
      toast.success('Signed in successfully')
      const requestedPath = new URLSearchParams(window.location.search).get('from')
      const destination = user?.role === 'SUPER_ADMIN'
        ? requestedPath || '/admin'
        : user?.kycStatus === 'APPROVED'
          ? requestedPath || '/dashboard'
          : '/kyc'
      router.replace(destination)
    } catch (error) {
      const backendFieldErrors = getBackendFieldErrors(error)
      if (Object.keys(backendFieldErrors).length > 0) {
        setFieldErrors(backendFieldErrors)
      } else {
        toast.error(getResponseErrorMessage(error))
      }
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  return (
    <div className="auth-form">
      <div className="auth-heading">
        <span>SECURE ACCESS</span>
        <h2>Welcome back</h2>
        <p>Sign in to continue to your TradeX workspace.</p>
      </div>
      <form onSubmit={submit} noValidate>
        <label>
          <RequiredLabel>Email or username</RequiredLabel>
          <input
            name="identifier"
            value={credentials.identifier}
            onChange={update}
            onBlur={() => validateFieldOnBlur('identifier')}
            required
            maxLength={254}
            placeholder="name@example.com"
            autoComplete="username"
            aria-invalid={Boolean(fieldErrors.identifier)}
            aria-describedby={fieldErrors.identifier ? 'login-identifier-error' : undefined}
          />
          <FieldError id="login-identifier-error" message={fieldErrors.identifier} />
        </label>
        <label>
          <div className="label-row">
            <RequiredLabel>Password</RequiredLabel>
            <Link href="/forgot-password">Forgot password?</Link>
          </div>
          <div className="password-field">
            <LockKeyhole size={16} />
            <input
              name="password"
              type={showPassword ? 'text' : 'password'}
              value={credentials.password}
              onChange={update}
              onBlur={() => validateFieldOnBlur('password')}
              required
              maxLength={72}
              placeholder="Enter password"
              autoComplete="current-password"
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'login-password-error' : undefined}
            />
            <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label="Toggle password" disabled={loading}>
              {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>
          <FieldError id="login-password-error" message={fieldErrors.password} />
        </label>
        <button className="button primary auth-submit" type="submit" disabled={loading}>
          {loading ? 'Signing in...' : 'Sign in'}
        </button>
      </form>
      <p className="auth-switch">New to TradeX? <Link href="/register">Create account</Link></p>
    </div>
  )
}
