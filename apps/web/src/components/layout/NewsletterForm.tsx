'use client'

import { useState, type FormEvent } from 'react'
import { trackNewsletterSignup } from '@/lib/tracking'

export interface NewsletterFormProps {
  variant?: 'dark' | 'light'
  previewMode?: boolean
}

export function NewsletterForm({
  variant = 'dark',
  previewMode = false,
}: NewsletterFormProps) {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle')
  const [feedback, setFeedback] = useState('')

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (previewMode) return
    if (status === 'submitting') return

    const trimmed = email.trim()
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
      setStatus('error')
      setFeedback('Please enter a valid email address')
      return
    }

    setStatus('submitting')
    setFeedback('')

    try {
      const response = await fetch('/shop/api/newsletter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email: trimmed }),
      })

      const data = (await response.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
      }

      if (response.ok && data.success) {
        setStatus('success')
        setFeedback(data.message || 'Thanks for subscribing!')
        setEmail('')
        trackNewsletterSignup()
      } else {
        setStatus('error')
        setFeedback(data.message || 'Subscription failed, please try again later.')
      }
    } catch {
      setStatus('error')
      setFeedback('Network error, please try again later.')
    }
  }

  const isDark = variant === 'dark'

  return (
    <div data-clarity-mask="true">
      <form
        aria-label="newsletter"
        onSubmit={handleSubmit}
        noValidate
        className="flex flex-col sm:flex-row gap-[10px]"
      >
        <label htmlFor={`newsletter-email-${variant}`} className="sr-only">
          Email address
        </label>
        <input
          id={`newsletter-email-${variant}`}
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            if (status !== 'idle') {
              setStatus('idle')
              setFeedback('')
            }
          }}
          disabled={status === 'submitting' || previewMode}
          placeholder="Enter your email"
          title={previewMode ? '仅支持客户只读预览' : undefined}
          className={`flex-1 min-w-0 rounded-[10px] px-[14px] py-[12px] text-[14px] transition-colors focus:outline-none disabled:opacity-60 ${
            isDark
              ? 'border border-[#2b2f3a] bg-[#12141b] text-white placeholder:text-[#7c8496] focus:border-white/50'
              : 'border border-[#d4d4d4] bg-white text-[#111] placeholder:text-[#8c8c8c] focus:border-[#111]'
          }`}
        />
        <button
          type="submit"
          disabled={status === 'submitting' || previewMode}
          title={previewMode ? '仅支持客户只读预览' : undefined}
          className={`rounded-[10px] px-[16px] py-[12px] text-[14px] font-semibold transition-colors cursor-pointer disabled:opacity-50 shrink-0 ${
            isDark
              ? 'bg-white text-[#0b0d12] hover:bg-[#79b2f8]'
              : 'bg-[#111] text-white hover:bg-[#333]'
          }`}
        >
          {status === 'submitting' ? 'Submitting...' : 'Subscribe'}
        </button>
      </form>

      {status === 'success' ? (
        <div
          role="status"
          className="mt-[12px] flex items-center gap-[10px] rounded-[12px] border border-[#14ae5c]/25 bg-[#eff9e6] px-[16px] py-[12px] text-[14px] leading-[1.5] text-[#2e7d32] shadow-[0_2px_4px_rgba(0,0,0,0.06)]"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#2e7d32"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-[20px] w-[20px] shrink-0"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M8.5 12.5l2.5 2.5 4.5-5" />
          </svg>
          <span>{feedback}</span>
        </div>
      ) : null}

      {status === 'error' && feedback ? (
        <p
          role="alert"
          className={`mt-[10px] text-[13px] font-medium ${
            isDark ? 'text-red-400' : 'text-[#b91c1c]'
          }`}
        >
          {feedback}
        </p>
      ) : null}
    </div>
  )
}
