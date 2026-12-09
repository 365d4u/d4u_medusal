'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { extractPaymentCardToken } from '@/lib/format'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

export function ConciergeCardLookup() {
  const router = useRouter()
  const [input, setInput] = useState('')
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    const token = extractPaymentCardToken(input)
    if (!token) {
      setError(
        'Please paste your full Payment Card link or access token.'
      )
      return
    }
    setError(null)
    router.push(`/custom-payment-cards/${encodeURIComponent(token)}`)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2.5">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-start gap-2.5">
        <Input
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            if (error) setError(null)
          }}
          placeholder="Paste your payment card link or token..."
          aria-label="Payment Card link or token"
          error={error}
          wrapperClassName="flex-1"
        />
        <Button type="submit" variant="primary" size="md" className="shrink-0 sm:mt-0.5">
          Open Payment Card
        </Button>
      </div>
    </form>
  )
}
