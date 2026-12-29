"use client"

import Link from 'next/link'

export default function UnsupportedAuthPage({ title, isVerify = false }) {
  return (
    <div className="auth-form">
      <div className="auth-heading">
        <span>ACCOUNT SECURITY</span>
        <h2>{title}</h2>
        <p>
          {isVerify
            ? 'Email verification is not exposed by the current backend API.'
            : 'Password reset is not exposed by the current backend API.'}
        </p>
      </div>
      <div className="notice">
        This workflow cannot be initiated safely until the backend provides the matching endpoint.
      </div>
      <Link className="button secondary auth-submit" href="/login">Return to sign in</Link>
    </div>
  )
}
