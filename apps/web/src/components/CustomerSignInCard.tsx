'use client'

import { useState, type FormEvent } from 'react'
import {
  describeStoreError,
  loginCustomer,
  saveCustomerSession,
} from '@/lib/store-api'
import { ComplianceAssurance } from './ComplianceAssurance'

interface CustomerSignInCardProps {
  onSignedIn: (token: string, email: string) => void
  notice?: string | null
}

export function CustomerSignInCard({
  onSignedIn,
  notice,
}: CustomerSignInCardProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!email.trim() || !password) {
      setError('Please enter both your email address and password.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const { token } = await loginCustomer(email, password)
      const normalizedEmail = email.trim().toLowerCase()
      saveCustomerSession(token, normalizedEmail)
      onSignedIn(token, normalizedEmail)
    } catch (err) {
      setError(describeStoreError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto max-w-md w-full space-y-6">
      <div className="maison-card p-6 sm:p-8 space-y-6">
        <div className="text-center space-y-2">
          <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
            Private Client Access
          </p>
          <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
            Sign In to Your Bespoke Orders
          </h1>
          <p className="text-sm text-[#5D564E] leading-relaxed">
            Review concept sketches, approve 3D renderings, track studio milestones, and manage flexible payments.
          </p>
        </div>

        {notice ? (
          <div className="rounded-xl border border-[#C4A265]/40 bg-[#FEF6EB] p-3.5 text-xs text-[#7A470E]">
            {notice}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-[#9E2A2B]/25 bg-[#FDF2F2] p-3.5 text-xs sm:text-sm text-[#9E2A2B]"
          >
            {error}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="client-email"
              className="block text-xs font-medium text-[#5D564E] mb-1.5"
            >
              Email Address
            </label>
            <input
              id="client-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="client@example.com"
              className="maison-input"
              disabled={submitting}
            />
          </div>

          <div>
            <label
              htmlFor="client-password"
              className="block text-xs font-medium text-[#5D564E] mb-1.5"
            >
              Password
            </label>
            <input
              id="client-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              className="maison-input"
              disabled={submitting}
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="maison-btn-primary w-full"
          >
            {submitting ? 'Signing In…' : 'Sign In Securely'}
          </button>
        </form>

        <p className="text-center text-[11px] text-[#8C8377] leading-relaxed">
          Session credentials are stored strictly for this browser tab via Bearer token authentication.
        </p>
      </div>

      <ComplianceAssurance compact />
    </div>
  )
}
