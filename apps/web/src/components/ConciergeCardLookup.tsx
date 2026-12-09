'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { extractPaymentCardToken } from '@/lib/format'

export function ConciergeCardLookup() {
  const router = useRouter()
  const [input, setInput] = useState('')
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    const token = extractPaymentCardToken(input)
    if (!token) {
      setError(
        'Please paste your full Concierge Payment Card link or access token.'
      )
      return
    }
    setError(null)
    router.push(`/custom-payment-cards/${encodeURIComponent(token)}`)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="flex flex-col sm:flex-row gap-2.5">
        <input
          type="text"
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            if (error) setError(null)
          }}
          placeholder="Paste your payment card link or token..."
          aria-label="Concierge Payment Card link or token"
          className="maison-input flex-1"
        />
        <button type="submit" className="maison-btn-secondary shrink-0">
          Open Payment Card
        </button>
      </div>
      {error ? <p className="text-xs text-[#9E2A2B]">{error}</p> : null}
    </form>
  )
}
