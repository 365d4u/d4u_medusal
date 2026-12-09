import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: '365D4U Bespoke Studio | Custom Fine Jewelry Portal',
  description:
    'Custom Handcrafted Fine Jewelry · Insured Physical Delivery · Complimentary Design & 3D Previews.',
  referrer: 'no-referrer',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col bg-[#FAF8F5] text-[#171513] antialiased">
        <div className="flex-1 flex flex-col">{children}</div>
        <footer className="border-t border-[#E8E2D8] bg-[#FFFFFF]/80 mt-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#5D564E]">
            <div>
              <p className="font-editorial text-sm tracking-[0.14em] uppercase text-[#171513]">
                365D4U Bespoke Maison
              </p>
              <p className="mt-1 text-[#8C8377]">
                Custom Handcrafted Fine Jewelry · Insured Physical Delivery · Complimentary Design &amp; 3D Previews
              </p>
            </div>
            <p className="text-[#8C8377]">
              Private Concierge Support · Encrypted Checkout · Signature Delivery
            </p>
          </div>
        </footer>
      </body>
    </html>
  )
}
