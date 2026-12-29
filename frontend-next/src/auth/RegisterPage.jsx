"use client"

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import toast from 'react-hot-toast'
import { Eye, EyeOff } from 'lucide-react'
import { authApi } from '../lib/services'

const registrationFieldNames = new Set([
  'firstName',
  'lastName',
  'email',
  'username',
  'password',
  'otp',
])

const registrationDetailFields = [
  'firstName',
  'lastName',
  'email',
  'username',
  'password',
  'confirmPassword',
]

const emailPattern = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/

const validateRegistrationField = (field, values) => {
  const value = values[field] || ''
  switch (field) {
    case 'firstName':
    case 'lastName': {
      const label = field === 'firstName' ? 'First name' : 'Last name'
      const trimmedValue = value.trim()
      if (!trimmedValue) return `${label} is required`
      if (trimmedValue.length > 80) return `${label} must be 80 characters or fewer`
      return ''
    }
    case 'email': {
      const email = value.trim()
      if (!email) return 'Email is required'
      if (email.length > 254) return 'Email must be 254 characters or fewer'
      if (!emailPattern.test(email)) return 'Enter a valid email address'
      return ''
    }
    case 'username': {
      const username = value.trim()
      if (!username) return 'Username is required'
      if (username.length < 3) return 'Username must be at least 3 characters'
      if (username.length > 30) return 'Username must be 30 characters or fewer'
      if (!/^[a-zA-Z0-9_]+$/.test(username)) {
        return 'Username can only contain letters, numbers, and underscores'
      }
      return ''
    }
    case 'password':
      if (!value) return 'Password is required'
      if (value.length < 12) return 'Password must be at least 12 characters'
      if (new TextEncoder().encode(value).length > 72) {
        return 'Password must not exceed 72 UTF-8 bytes'
      }
      return ''
    case 'confirmPassword':
      if (!value) return 'Confirm password is required'
      if (value !== values.password) return 'Passwords do not match'
      return ''
    case 'otp':
      if (!value) return 'Verification code is required'
      if (!/^\d{6}$/.test(value)) return 'Enter a valid six-digit code'
      return ''
    default:
      return ''
  }
}

const validateFields = (fields, values) => fields.reduce((errors, field) => {
  const message = validateRegistrationField(field, values)
  if (message) errors[field] = message
  return errors
}, {})

const getResponseErrorMessage = (error, fallback) => {
  const responseData = error.response?.data
  if (typeof responseData === 'string' && responseData.trim()) return responseData.trim()
  if (typeof responseData?.message === 'string' && responseData.message.trim()) {
    return responseData.message
  }
  return fallback
}

const getBackendFieldErrors = (error) => {
  const issues = error.response?.data?.errors
  if (!Array.isArray(issues)) return {}

  return issues.reduce((fieldErrors, issue) => {
    if (
      registrationFieldNames.has(issue?.field)
      && typeof issue?.message === 'string'
    ) {
      fieldErrors[issue.field] = fieldErrors[issue.field]
        ? `${fieldErrors[issue.field]} ${issue.message}`
        : issue.message
    }
    return fieldErrors
  }, {})
}

function FieldError({ id, message }) {
  if (!message) return null
  return <small id={id} className="field-error" role="alert">{message}</small>
}

function RequiredLabel({ children }) {
  return (
    <span>
      {children}<span className="required-marker" aria-hidden="true"> *</span>
    </span>
  )
}

export default function RegisterPage() {
  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    username: '',
    password: '',
    confirmPassword: '',
  })
  const [step, setStep] = useState('details')
  const [registrationId, setRegistrationId] = useState('')
  const [otp, setOtp] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [resendAvailableAt, setResendAvailableAt] = useState('')
  const [now, setNow] = useState(0)
  const [fieldErrors, setFieldErrors] = useState({})
  const [touched, setTouched] = useState({})
  const [loading, setLoading] = useState(false)
  const [resending, setResending] = useState(false)
  const [verified, setVerified] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const router = useRouter()

  const update = (event) => {
    const { name, value } = event.target
    const nextForm = { ...form, [name]: value }
    setForm(nextForm)
    setFieldErrors((current) => {
      const fieldsToValidate = name === 'password' ? [name, 'confirmPassword'] : [name]
      const next = { ...current }
      let changed = false
      fieldsToValidate.forEach((field) => {
        if (!touched[field] && !current[field]) return
        const message = validateRegistrationField(field, { ...nextForm, otp })
        if (message) {
          if (current[field] !== message) {
            next[field] = message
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

  const updateOtp = (event) => {
    const nextOtp = event.target.value.replace(/\D/g, '').slice(0, 6)
    setOtp(nextOtp)
    setFieldErrors((current) => {
      if (!touched.otp && !current.otp) return current
      const message = validateRegistrationField('otp', { ...form, otp: nextOtp })
      const next = { ...current }
      if (message) {
        if (current.otp === message) return current
        next.otp = message
      } else {
        delete next.otp
      }
      return next
    })
  }

  const validateFieldOnBlur = (field) => {
    setTouched((current) => ({ ...current, [field]: true }))
    setFieldErrors((current) => {
      const message = validateRegistrationField(field, { ...form, otp })
      if (!message && !current[field]) return current
      const next = { ...current }
      if (message) next[field] = message
      else delete next[field]
      return next
    })
  }

  const showRequestError = (error, fallback) => {
    const backendFieldErrors = getBackendFieldErrors(error)
    if (Object.keys(backendFieldErrors).length > 0) {
      setFieldErrors(backendFieldErrors)
      return
    }
    toast.error(getResponseErrorMessage(error, fallback))
  }

  useEffect(() => {
    if (step !== 'verify' || verified) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [step, verified])

  useEffect(() => {
    if (!verified) return undefined
    const timer = window.setTimeout(() => router.push('/login'), 1800)
    return () => window.clearTimeout(timer)
  }, [verified, router])

  const expiresIn = Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000))
  const resendIn = Math.max(0, Math.ceil((new Date(resendAvailableAt).getTime() - now) / 1000))
  const formatCountdown = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`

  const sendCode = async (event) => {
    event.preventDefault()
    setTouched((current) => ({
      ...current,
      ...Object.fromEntries(registrationDetailFields.map((field) => [field, true])),
    }))
    const validationErrors = validateFields(registrationDetailFields, form)
    setFieldErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) {
      return
    }

    setLoading(true)
    try {
      const response = await authApi.sendRegistrationOtp({
        firstName: form.firstName,
        lastName: form.lastName,
        email: form.email,
        username: form.username,
        password: form.password,
      })
      const responseBody = response.data
      if (responseBody?.success !== true) {
        showRequestError({ response: { data: responseBody } }, 'Unable to send verification code')
        return
      }

      const verification = responseBody.data
      if (
        typeof verification?.registrationId !== 'string'
        || !verification.registrationId.trim()
        || typeof verification.expiresAt !== 'string'
        || !Number.isFinite(Date.parse(verification.expiresAt))
        || typeof verification.resendAvailableAt !== 'string'
        || !Number.isFinite(Date.parse(verification.resendAvailableAt))
      ) {
        toast.error('Unable to send verification code')
        return
      }

      setRegistrationId(verification.registrationId)
      setExpiresAt(verification.expiresAt)
      setResendAvailableAt(verification.resendAvailableAt)
      setNow(Date.now())
      setStep('verify')
      toast.success(responseBody.message || 'If eligible, a verification email has been queued')
    } catch (error) {
      showRequestError(error, 'Unable to send verification code')
    } finally {
      setLoading(false)
    }
  }

  const resendCode = async () => {
    if (resendIn > 0 || resending || !registrationId) return
    setResending(true)
    try {
      const response = await authApi.resendRegistrationOtp(registrationId)
      const verification = response.data.data
      setExpiresAt(verification.expiresAt)
      setResendAvailableAt(verification.resendAvailableAt)
      setOtp('')
      setFieldErrors((current) => {
        if (!current.otp) return current
        const next = { ...current }
        delete next.otp
        return next
      })
      setNow(Date.now())
      toast.success(response.data?.message || 'A new verification email has been queued')
    } catch (error) {
      showRequestError(error, 'Unable to resend verification code')
    } finally {
      setResending(false)
    }
  }

  const verifyCode = async (event) => {
    event.preventDefault()
    setTouched((current) => ({ ...current, otp: true }))
    const otpError = validateRegistrationField('otp', { ...form, otp })
    setFieldErrors((current) => {
      if (!otpError && !current.otp) return current
      const next = { ...current }
      if (otpError) next.otp = otpError
      else delete next.otp
      return next
    })
    if (otpError || loading || expiresIn === 0) return
    setLoading(true)
    try {
      const response = await authApi.verifyRegistrationOtp({ registrationId, otp })
      setVerified(true)
      setOtp('')
      setForm((current) => ({ ...current, password: '', confirmPassword: '' }))
      toast.success(response.data?.message || 'Email verified successfully')
    } catch (error) {
      showRequestError(error, 'Unable to verify email')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="auth-form">
      {step === 'details' ? (
        <>
          <div className="auth-heading">
            <span>NEW ACCOUNT</span>
            <h2>Create your TradeX account</h2>
            <p>Verify your email before your account is created. Passwords require at least 12 characters.</p>
          </div>
          <form onSubmit={sendCode} noValidate>
            <div className="field-grid">
              <label>
                <RequiredLabel>First name</RequiredLabel>
                <input
                  name="firstName"
                  value={form.firstName}
                  onChange={update}
                  onBlur={() => validateFieldOnBlur('firstName')}
                  required
                  maxLength={80}
                  autoComplete="given-name"
                  disabled={loading}
                  aria-invalid={Boolean(fieldErrors.firstName)}
                  aria-describedby={fieldErrors.firstName ? 'register-first-name-error' : undefined}
                />
                <FieldError id="register-first-name-error" message={fieldErrors.firstName} />
              </label>
              <label>
                <RequiredLabel>Last name</RequiredLabel>
                <input
                  name="lastName"
                  value={form.lastName}
                  onChange={update}
                  onBlur={() => validateFieldOnBlur('lastName')}
                  required
                  maxLength={80}
                  autoComplete="family-name"
                  disabled={loading}
                  aria-invalid={Boolean(fieldErrors.lastName)}
                  aria-describedby={fieldErrors.lastName ? 'register-last-name-error' : undefined}
                />
                <FieldError id="register-last-name-error" message={fieldErrors.lastName} />
              </label>
            </div>
            <label>
              <RequiredLabel>Email</RequiredLabel>
              <input
                name="email"
                type="email"
                value={form.email}
                onChange={update}
                onBlur={() => validateFieldOnBlur('email')}
                required
                maxLength={254}
                autoComplete="email"
                disabled={loading}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
              />
              <FieldError id="register-email-error" message={fieldErrors.email} />
            </label>
            <label>
              <RequiredLabel>Username</RequiredLabel>
              <input
                name="username"
                value={form.username}
                onChange={update}
                onBlur={() => validateFieldOnBlur('username')}
                required
                minLength={3}
                maxLength={30}
                pattern="[a-zA-Z0-9_]+"
                autoComplete="username"
                disabled={loading}
                aria-invalid={Boolean(fieldErrors.username)}
                aria-describedby={fieldErrors.username ? 'register-username-error' : undefined}
              />
              <FieldError id="register-username-error" message={fieldErrors.username} />
            </label>
            <div className="auth-password-control">
              <label htmlFor="register-password"><RequiredLabel>Password</RequiredLabel></label>
              <div className="password-field password-field--toggle-only">
                <input
                  id="register-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  value={form.password}
                  onChange={update}
                  onBlur={() => validateFieldOnBlur('password')}
                  required
                  minLength={12}
                  autoComplete="new-password"
                  disabled={loading}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={fieldErrors.password ? 'register-password-error' : undefined}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  disabled={loading}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                </button>
              </div>
              <FieldError id="register-password-error" message={fieldErrors.password} />
            </div>
            <div className="auth-password-control">
              <label htmlFor="register-confirm-password"><RequiredLabel>Confirm password</RequiredLabel></label>
              <div className="password-field password-field--toggle-only">
                <input
                  id="register-confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  value={form.confirmPassword}
                  onChange={update}
                  onBlur={() => validateFieldOnBlur('confirmPassword')}
                  required
                  minLength={12}
                  autoComplete="new-password"
                  disabled={loading}
                  aria-invalid={Boolean(fieldErrors.confirmPassword)}
                  aria-describedby={fieldErrors.confirmPassword ? 'register-confirm-password-error' : undefined}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((value) => !value)}
                  disabled={loading}
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  aria-pressed={showConfirmPassword}
                >
                  {showConfirmPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                </button>
              </div>
              <FieldError id="register-confirm-password-error" message={fieldErrors.confirmPassword} />
            </div>
            <button className="button primary auth-submit" type="submit" disabled={loading}>
              {loading ? 'Sending code...' : 'Send Verification Code'}
            </button>
          </form>
        </>
      ) : (
        <>
          <div className="auth-heading">
            <span>EMAIL VERIFICATION</span>
            <h2>Verify Your Email</h2>
            <p>
              Enter the six-digit code sent to <strong>{form.email}</strong>.
              If you already have a TradeX account, sign in instead.
            </p>
          </div>
          {verified ? (
            <div className="notice" role="status" aria-live="polite">
              <strong>Registration complete</strong>
              <br />
              Redirecting you to sign in…
            </div>
          ) : (
            <>
              <form onSubmit={verifyCode} noValidate>
                <label>
                  <RequiredLabel>Six-digit verification code</RequiredLabel>
                  <input
                    name="otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    value={otp}
                    onChange={updateOtp}
                    onBlur={() => validateFieldOnBlur('otp')}
                    aria-label="Six-digit verification code"
                    aria-invalid={Boolean(fieldErrors.otp)}
                    aria-describedby={fieldErrors.otp ? 'register-otp-error' : undefined}
                    required
                  />
                  <FieldError id="register-otp-error" message={fieldErrors.otp} />
                </label>
                <p className="auth-countdown" role="status" aria-live="polite">
                  {expiresIn > 0
                    ? `Code expires in ${formatCountdown(expiresIn)}`
                    : 'This code has expired. Request a new one.'}
                </p>
                <button className="button primary auth-submit" type="submit" disabled={loading || otp.length !== 6 || expiresIn === 0}>
                  {loading ? 'Verifying...' : 'Verify Email'}
                </button>
              </form>
              <button
                className="button secondary full auth-resend"
                type="button"
                onClick={resendCode}
                disabled={resending || resendIn > 0}
              >
                {resending ? 'Sending new code...' : resendIn > 0 ? `Resend code in ${formatCountdown(resendIn)}` : 'Resend Verification Code'}
              </button>
            </>
          )}
        </>
      )}
      <p className="auth-switch">Already registered? <Link href="/login">Sign in</Link></p>
    </div>
  )
}
