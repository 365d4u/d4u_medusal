import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useState } from 'react'

type LegacyMetadata = Record<string, unknown> & { video?: string }
type Product = { id: string; metadata?: Record<string, unknown> & { legacy?: LegacyMetadata } }

async function readProduct(response: Response): Promise<Product> {
  const payload = await response.json()
  if (!response.ok || !payload.product) throw new Error(payload.message || 'Could not save the product video.')
  return payload.product
}

function ProductR2Video({ data }: { data: Product }) {
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [storedUrl, setStoredUrl] = useState(data.metadata?.legacy?.video || '')
  const [pendingUrl, setPendingUrl] = useState('')
  const url = pendingUrl || storedUrl
  const endpoint = '/admin/products/' + encodeURIComponent(data.id)

  return <section style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: 12, padding: 24 }}>
    <h2>Product video</h2>
    {url && <video aria-label="Product video preview" controls playsInline preload="metadata" src={url}
      style={{ display: 'block', maxWidth: '100%', maxHeight: 320, margin: '12px 0' }} />}
    <input type="file" accept="video/mp4,video/quicktime,.mp4,.m4v,.mov" aria-label="Choose product video"
      disabled={!!status} onChange={async event => {
        const input = event.currentTarget
        const file = input.files?.[0]
        if (!file) return
        input.value = ''
        setPendingUrl('')
        setError('')
        setStatus('Preparing video…')
        try {
          const { uploadR2Video } = await import('../../../../storefront/public/assets/r2-video/upload.js')
          const video = await uploadR2Video(file, {
            endpoint: '/admin/r2-video-upload', maxBytes: 50 * 1024 ** 2, onStatus: setStatus,
          })
          setPendingUrl(video.url)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : 'Video upload failed.')
        } finally {
          setStatus('')
        }
      }} />
    <button type="button" disabled={!pendingUrl || !!status} onClick={async () => {
      setStatus('Saving video URL…')
      setError('')
      try {
        const current = await readProduct(await fetch(endpoint, { credentials: 'same-origin', cache: 'no-store' }))
        const metadata = { ...current.metadata, legacy: { ...current.metadata?.legacy, video: pendingUrl } }
        await readProduct(await fetch(endpoint, {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ metadata }),
        }))
        setStoredUrl(pendingUrl)
        setPendingUrl('')
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'Could not save the product video.')
      } finally {
        setStatus('')
      }
    }}>Save video</button>
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}

export const config = defineWidgetConfig({ zone: 'product.details.after' })
export default ProductR2Video
