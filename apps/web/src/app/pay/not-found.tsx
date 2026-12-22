import { PageContainer } from '@/components/layout/PageContainer'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

export default function PayNotFoundPage() {
  return (
    <PageContainer width="narrow" maskSensitiveContent>
      <Card
        padding="lg"
        className="mx-auto my-12 max-w-xl text-center space-y-5"
        data-testid="pay-link-not-found"
      >
        <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
          365D4U Secure Payment
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
          Payment Link Not Found or Incomplete
        </h1>
        <p className="text-sm text-[#595959] leading-relaxed">
          This payment link is incomplete or no longer active. Please open the full payment link sent by your jewelry advisor or return to the store.
        </p>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <ButtonLink href="/" variant="primary" className="w-full sm:w-auto">
            Return to Store
          </ButtonLink>
          <ButtonLink href="/contact" variant="secondary" className="w-full sm:w-auto">
            Contact Us
          </ButtonLink>
        </div>
      </Card>
    </PageContainer>
  )
}
