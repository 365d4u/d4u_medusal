'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  describeStoreError,
  loginCustomer,
  saveCustomerSession,
} from '@/lib/store-api'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { ComplianceAssurance } from './ComplianceAssurance'

interface CustomerSignInCardProps {
  onSignedIn: (token: string, email: string) => void
  notice?: string | null
  title?: string
  subtitle?: string
  submitLabel?: string
  compact?: boolean
}

export function CustomerSignInCard({
  onSignedIn,
  notice,
  title = 'Sign In to Your Custom Orders',
  subtitle = 'Review concept sketches, inspect 3D renderings, track studio milestones, and manage flexible payments.',
  submitLabel = 'Sign In Securely',
  compact = false,
}: CustomerSignInCardProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const loginSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loginSeqRef.current += 1
    }
  }, [])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!email.trim() || !password) {
      setError('Please enter both your email address and password.')
      return
    }
    const seq = ++loginSeqRef.current
    const normalizedEmail = email.trim().toLowerCase()
    setSubmitting(true)
    setError(null)
    try {
      const { token } = await loginCustomer(normalizedEmail, password)
      if (!mountedRef.current || seq !== loginSeqRef.current) {
        return
      }
      saveCustomerSession(token, normalizedEmail)
      onSignedIn(token, normalizedEmail)
    } catch (err) {
      if (!mountedRef.current || seq !== loginSeqRef.current) {
        return
      }
      setError(describeStoreError(err))
    } finally {
      if (mountedRef.current && seq === loginSeqRef.current) {
        setSubmitting(false)
      }
    }
  }

  return (
    <div className={compact ? 'w-full space-y-4' : 'mx-auto max-w-md w-full space-y-6'}>
      <Card padding={compact ? 'md' : 'lg'} className="space-y-6">
        <div className="text-center space-y-2">
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            365D4U Client Portal
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            {title}
          </h1>
          <p className="text-xs sm:text-sm text-[#595959] leading-relaxed">
            {subtitle}
          </p>
        </div>

        {notice ? <Alert variant="warning">{notice}</Alert> : null}

        {error ? <Alert variant="danger">{error}</Alert> : null}

        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            id="client-email"
            label="Email Address"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="client@example.com"
            disabled={submitting}
          />

          <Input
            id="client-password"
            label="Password"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter your password"
            disabled={submitting}
          />

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
          >
            {submitting ? 'Signing In…' : submitLabel}
          </Button>
        </form>

        <p className="text-center text-[11px] text-[#737373] leading-relaxed">
          Your encrypted private session stays strictly in this browser tab and clears when the tab closes.
        </p>
      </Card>

      {!compact ? <ComplianceAssurance compact /> : null}
    </div>
  )
}
