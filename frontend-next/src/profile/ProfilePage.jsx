"use client"

import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import { Eye, EyeOff } from 'lucide-react'
import { userApi, kycApi } from '../lib/services'
import { useAuth } from '../context/authContextValue'
import { ErrorState, Skeleton, StatusBadge } from '../components/UI'

const profileFields = ['firstName', 'lastName', 'phone', 'country']
const profileBackendFields = new Set(profileFields)
const passwordFields = ['currentPassword', 'newPassword', 'confirmPassword']
const passwordBackendFields = new Set(['currentPassword', 'newPassword'])

const validateProfileField = (field, values) => {
  const value = values[field] || ''
  const trimmedValue = value.trim()

  if (field === 'firstName' || field === 'lastName') {
    const label = field === 'firstName' ? 'First name' : 'Last name'
    if (trimmedValue.length > 100) return `${label} must be 100 characters or fewer`
    return ''
  }

  if (field === 'country') {
    if (trimmedValue.length > 100) return 'Country must be 100 characters or fewer'
    return ''
  }

  if (field === 'phone') {
    if (!trimmedValue) return ''
    const digitCount = trimmedValue.replace(/\D/g, '').length
    if (
      !/^\+?[\d\s().-]+$/.test(trimmedValue)
      || digitCount < 7
      || digitCount > 15
    ) {
      return 'Enter a valid phone number'
    }
    if (trimmedValue.length > 30) return 'Phone must be 30 characters or fewer'
  }

  return ''
}

const validateProfileFields = (values) => profileFields.reduce((errors, field) => {
  const message = validateProfileField(field, values)
  if (message) errors[field] = message
  return errors
}, {})

const validatePasswordField = (field, values) => {
  const value = values[field] || ''

  if (field === 'currentPassword') {
    if (!value) return 'Current password is required'
    if (value.length > 72) return 'Current password must be 72 characters or fewer'
    return ''
  }

  if (field === 'newPassword') {
    if (!value) return 'New password is required'
    if (value.length < 12) return 'New password must be at least 12 characters'
    if (new TextEncoder().encode(value).length > 72) {
      return 'New password must not exceed 72 UTF-8 bytes'
    }
    return ''
  }

  if (field === 'confirmPassword') {
    if (!value) return 'Confirm password is required'
    if (value !== values.newPassword) return 'Passwords do not match'
  }

  return ''
}

const validatePasswordFields = (values) => passwordFields.reduce((errors, field) => {
  const message = validatePasswordField(field, values)
  if (message) errors[field] = message
  return errors
}, {})

const getBackendFieldErrors = (error, allowedFields) => {
  const issues = error.response?.data?.errors
  if (!Array.isArray(issues)) return {}

  return issues.reduce((fieldErrors, issue) => {
    if (allowedFields.has(issue?.field) && typeof issue?.message === 'string') {
      fieldErrors[issue.field] = fieldErrors[issue.field]
        ? `${fieldErrors[issue.field]} ${issue.message}`
        : issue.message
    }
    return fieldErrors
  }, {})
}

const getResponseErrorMessage = (error, fallback) => {
  const responseData = error.response?.data
  if (typeof responseData === 'string' && responseData.trim()) return responseData.trim()
  if (typeof responseData?.message === 'string' && responseData.message.trim()) {
    return responseData.message
  }
  if (!error.response && error.request) {
    return 'Unable to reach the server. Check your connection and try again.'
  }
  return fallback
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

export default function ProfilePage() {
  const queryClient = useQueryClient()
  const { logout } = useAuth()
  const router = useRouter()
  const profile = useQuery({
    queryKey: ['profile'],
    queryFn: async () => (await userApi.profile()).data.data.profile,
  })
  const kyc = useQuery({
    queryKey: ['kyc-status'],
    queryFn: async () => (await kycApi.status()).data.data,
  })
  const [form, setForm] = useState({})
  const [profileErrors, setProfileErrors] = useState({})
  const [profileTouched, setProfileTouched] = useState({})
  const [passwords, setPasswords] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  })
  const [passwordErrors, setPasswordErrors] = useState({})
  const [passwordTouched, setPasswordTouched] = useState({})
  const [showPasswords, setShowPasswords] = useState({
    currentPassword: false,
    newPassword: false,
    confirmPassword: false,
  })
  const profileSubmitting = useRef(false)
  const passwordSubmitting = useRef(false)

  const kycCountry = typeof kyc.data?.latestRecord?.country === 'string'
    ? kyc.data.latestRecord.country.trim()
    : ''
  const profileForm = {
    firstName: form.firstName ?? profile.data?.firstName ?? '',
    lastName: form.lastName ?? profile.data?.lastName ?? '',
    phone: form.phone ?? profile.data?.phone ?? '',
    country: form.country ?? (kycCountry || profile.data?.country || ''),
  }

  const updateProfile = useMutation({
    mutationFn: (data) => userApi.updateProfile(data),
    onSuccess: (response) => {
      toast.success(response.data?.message || 'Profile updated')
      queryClient.invalidateQueries({ queryKey: ['profile'] })
    },
    onError: (error) => {
      const backendFieldErrors = getBackendFieldErrors(error, profileBackendFields)
      if (Object.keys(backendFieldErrors).length > 0) {
        setProfileErrors(backendFieldErrors)
      } else {
        toast.error(getResponseErrorMessage(error, 'Unable to update profile'))
      }
    },
    onSettled: () => {
      profileSubmitting.current = false
    },
  })

  const changePassword = useMutation({
    mutationFn: (data) => userApi.changePassword(data),
    onSuccess: () => {
      toast.success('Password changed. This session will remain active until expiration.')
      setPasswords({ currentPassword: '', newPassword: '', confirmPassword: '' })
      setPasswordErrors({})
      setPasswordTouched({})
    },
    onError: (error) => {
      const backendFieldErrors = getBackendFieldErrors(error, passwordBackendFields)
      if (Object.keys(backendFieldErrors).length > 0) {
        setPasswordErrors(backendFieldErrors)
      } else {
        toast.error(getResponseErrorMessage(error, 'Unable to change password'))
      }
    },
    onSettled: () => {
      passwordSubmitting.current = false
    },
  })

  const updateProfileField = (event) => {
    const { name, value } = event.target
    const nextForm = { ...profileForm, [name]: value }
    setForm((current) => ({ ...current, [name]: value }))
    setProfileErrors((current) => {
      if (!profileTouched[name] && !current[name]) return current
      const message = validateProfileField(name, nextForm)
      if (message === current[name]) return current
      const next = { ...current }
      if (message) next[name] = message
      else delete next[name]
      return next
    })
  }

  const validateProfileFieldOnBlur = (field) => {
    setProfileTouched((current) => ({ ...current, [field]: true }))
    setProfileErrors((current) => {
      const message = validateProfileField(field, profileForm)
      if (message === current[field]) return current
      const next = { ...current }
      if (message) next[field] = message
      else delete next[field]
      return next
    })
  }

  const submitProfile = (event) => {
    event.preventDefault()
    if (updateProfile.isPending || profileSubmitting.current) return

    setProfileTouched(Object.fromEntries(profileFields.map((field) => [field, true])))
    const validationErrors = validateProfileFields(profileForm)
    setProfileErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) return

    profileSubmitting.current = true
    updateProfile.mutate(Object.fromEntries(
      profileFields.map((field) => [field, profileForm[field].trim()]),
    ))
  }

  const updatePasswordField = (event) => {
    const { name, value } = event.target
    const nextPasswords = { ...passwords, [name]: value }
    setPasswords(nextPasswords)
    setPasswordErrors((current) => {
      const fieldsToValidate = name === 'newPassword'
        ? ['newPassword', 'confirmPassword']
        : [name]
      const next = { ...current }
      let changed = false

      fieldsToValidate.forEach((field) => {
        if (!passwordTouched[field] && !current[field]) return
        const message = validatePasswordField(field, nextPasswords)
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

  const validatePasswordFieldOnBlur = (field) => {
    setPasswordTouched((current) => ({ ...current, [field]: true }))
    setPasswordErrors((current) => {
      const message = validatePasswordField(field, passwords)
      if (message === current[field]) return current
      const next = { ...current }
      if (message) next[field] = message
      else delete next[field]
      return next
    })
  }

  const submitPassword = (event) => {
    event.preventDefault()
    if (changePassword.isPending || passwordSubmitting.current) return

    setPasswordTouched(Object.fromEntries(passwordFields.map((field) => [field, true])))
    const validationErrors = validatePasswordFields(passwords)
    setPasswordErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) return

    passwordSubmitting.current = true
    changePassword.mutate({
      currentPassword: passwords.currentPassword,
      newPassword: passwords.newPassword,
    })
  }

  const togglePasswordVisibility = (field) => {
    setShowPasswords((current) => ({ ...current, [field]: !current[field] }))
  }

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">ACCOUNT</span><h1>Profile & security</h1></div>
      </div>
      {profile.isLoading ? <Skeleton rows={6} /> : profile.isError ? <ErrorState /> : (
        <div className="content-grid profile-grid">
          <section className="panel">
            <div className="panel-heading"><div><span className="eyebrow">PERSONAL</span><h2>Profile details</h2></div></div>
            <form className="form-stack" onSubmit={submitProfile} noValidate>
              <div className="field-grid">
                <label>
                  First name
                  <input
                    name="firstName"
                    value={profileForm.firstName}
                    onChange={updateProfileField}
                    onBlur={() => validateProfileFieldOnBlur('firstName')}
                    maxLength={100}
                    aria-invalid={Boolean(profileErrors.firstName)}
                    aria-describedby={profileErrors.firstName ? 'profile-first-name-error' : undefined}
                  />
                  <FieldError id="profile-first-name-error" message={profileErrors.firstName} />
                </label>
                <label>
                  Last name
                  <input
                    name="lastName"
                    value={profileForm.lastName}
                    onChange={updateProfileField}
                    onBlur={() => validateProfileFieldOnBlur('lastName')}
                    maxLength={100}
                    aria-invalid={Boolean(profileErrors.lastName)}
                    aria-describedby={profileErrors.lastName ? 'profile-last-name-error' : undefined}
                  />
                  <FieldError id="profile-last-name-error" message={profileErrors.lastName} />
                </label>
              </div>
              <label>
                Phone
                <input
                  name="phone"
                  type="tel"
                  value={profileForm.phone}
                  onChange={updateProfileField}
                  onBlur={() => validateProfileFieldOnBlur('phone')}
                  maxLength={30}
                  aria-invalid={Boolean(profileErrors.phone)}
                  aria-describedby={profileErrors.phone ? 'profile-phone-error' : undefined}
                />
                <FieldError id="profile-phone-error" message={profileErrors.phone} />
              </label>
              <label>
                Country
                <input
                  name="country"
                  value={profileForm.country}
                  onChange={updateProfileField}
                  onBlur={() => validateProfileFieldOnBlur('country')}
                  maxLength={100}
                  aria-invalid={Boolean(profileErrors.country)}
                  aria-describedby={profileErrors.country ? 'profile-country-error' : undefined}
                />
                <FieldError id="profile-country-error" message={profileErrors.country} />
                {kyc.isLoading && <small>Checking for a country saved during KYC…</small>}
                {kyc.isError && (
                  <small className="field-error" role="status">
                    Could not load the KYC country. Your saved profile country is shown if available.
                  </small>
                )}
                {kyc.isSuccess && !kycCountry && (
                  <small>No country is saved in KYC yet. You can enter one for your profile.</small>
                )}
              </label>
              <div className="detail-list compact-list">
                <div><span>Email</span><strong>{profile.data.email}</strong></div>
                <div><span>Username</span><strong>{profile.data.username}</strong></div>
                <div><span>Account status</span><StatusBadge status={profile.data.status} /></div>
                <div><span>KYC status</span><StatusBadge status={profile.data.kycStatus} /></div>
              </div>
              <button className="button primary" type="submit" disabled={updateProfile.isPending}>
                {updateProfile.isPending ? 'Saving...' : 'Save profile'}
              </button>
            </form>
          </section>

          <div className="profile-side">
            <section className="panel">
              <div className="panel-heading"><div><span className="eyebrow">SECURITY</span><h2>Change password</h2></div></div>
              <form className="form-stack" onSubmit={submitPassword} noValidate>
                <label>
                  <RequiredLabel>Current password</RequiredLabel>
                  <div className="password-field password-field--toggle-only">
                    <input
                      name="currentPassword"
                      type={showPasswords.currentPassword ? 'text' : 'password'}
                      value={passwords.currentPassword}
                      onChange={updatePasswordField}
                      onBlur={() => validatePasswordFieldOnBlur('currentPassword')}
                      required
                      maxLength={72}
                      autoComplete="current-password"
                      disabled={changePassword.isPending}
                      aria-invalid={Boolean(passwordErrors.currentPassword)}
                      aria-describedby={passwordErrors.currentPassword ? 'profile-current-password-error' : undefined}
                    />
                    <button
                      type="button"
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => togglePasswordVisibility('currentPassword')}
                      disabled={changePassword.isPending}
                      aria-label={showPasswords.currentPassword ? 'Hide current password' : 'Show current password'}
                      aria-pressed={showPasswords.currentPassword}
                    >
                      {showPasswords.currentPassword
                        ? <EyeOff size={17} aria-hidden="true" />
                        : <Eye size={17} aria-hidden="true" />}
                    </button>
                  </div>
                  <FieldError id="profile-current-password-error" message={passwordErrors.currentPassword} />
                </label>
                <label>
                  <RequiredLabel>New password</RequiredLabel>
                  <div className="password-field password-field--toggle-only">
                    <input
                      name="newPassword"
                      type={showPasswords.newPassword ? 'text' : 'password'}
                      value={passwords.newPassword}
                      onChange={updatePasswordField}
                      onBlur={() => validatePasswordFieldOnBlur('newPassword')}
                      required
                      minLength={12}
                      autoComplete="new-password"
                      disabled={changePassword.isPending}
                      aria-invalid={Boolean(passwordErrors.newPassword)}
                      aria-describedby={passwordErrors.newPassword ? 'profile-new-password-error' : undefined}
                    />
                    <button
                      type="button"
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => togglePasswordVisibility('newPassword')}
                      disabled={changePassword.isPending}
                      aria-label={showPasswords.newPassword ? 'Hide new password' : 'Show new password'}
                      aria-pressed={showPasswords.newPassword}
                    >
                      {showPasswords.newPassword
                        ? <EyeOff size={17} aria-hidden="true" />
                        : <Eye size={17} aria-hidden="true" />}
                    </button>
                  </div>
                  <FieldError id="profile-new-password-error" message={passwordErrors.newPassword} />
                </label>
                <label>
                  <RequiredLabel>Confirm new password</RequiredLabel>
                  <div className="password-field password-field--toggle-only">
                    <input
                      name="confirmPassword"
                      type={showPasswords.confirmPassword ? 'text' : 'password'}
                      value={passwords.confirmPassword}
                      onChange={updatePasswordField}
                      onBlur={() => validatePasswordFieldOnBlur('confirmPassword')}
                      required
                      autoComplete="new-password"
                      disabled={changePassword.isPending}
                      aria-invalid={Boolean(passwordErrors.confirmPassword)}
                      aria-describedby={passwordErrors.confirmPassword ? 'profile-confirm-password-error' : undefined}
                    />
                    <button
                      type="button"
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => togglePasswordVisibility('confirmPassword')}
                      disabled={changePassword.isPending}
                      aria-label={showPasswords.confirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      aria-pressed={showPasswords.confirmPassword}
                    >
                      {showPasswords.confirmPassword
                        ? <EyeOff size={17} aria-hidden="true" />
                        : <Eye size={17} aria-hidden="true" />}
                    </button>
                  </div>
                  <FieldError id="profile-confirm-password-error" message={passwordErrors.confirmPassword} />
                </label>
                <button className="button secondary full" type="submit" disabled={changePassword.isPending}>
                  {changePassword.isPending ? 'Updating...' : 'Update password'}
                </button>
              </form>
            </section>
            <section className="panel">
              <div className="panel-heading"><div><span className="eyebrow">SESSION</span><h2>Account controls</h2></div></div>
              <div className="notice">Two-factor setup and active-session management are not exposed by the current backend.</div>
              <button className="button danger full" type="button" onClick={async () => { await logout(); router.push('/login') }}>
                Log out
              </button>
            </section>
          </div>
        </div>
      )}
    </div>
  )
}
