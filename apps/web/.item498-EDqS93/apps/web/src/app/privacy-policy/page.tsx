import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { PRIVACY_COOKIES, PRIVACY_TOC } from '@/content/pages/legal'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/privacy-policy',
  title: 'Privacy Policy',
  description:
    '365D4U | Custom365D Privacy Policy covering personal information collection, consent, PCI-DSS payment security, cookies, SMS/MMS messaging privacy, and data rights.',
})

export default function PrivacyPolicyPage() {
  return (
    <EditorialPageShell
      eyebrow="Data Protection & Privacy"
      title="Privacy Policy"
      subtitle="How 365D4U | Custom365D (operated by Masterpiece Innovation Design Co., Limited) collects, uses, safeguards, and honors your privacy choices across web, payment, and SMS channels."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Information', href: '/about' },
        { label: 'Privacy Policy' },
      ]}
      toc={PRIVACY_TOC}
    >
      <EditorialSection id="section-1" title="Section 1 – What Do We Do With Your Information?">
        <p className="m-0">
          When you purchase something from our store, as part of the buying and selling
          process, we collect the personal information you give us such as your name,
          address, and email address.
        </p>
        <p className="m-0">
          When you browse our store, we also automatically receive your computer’s internet
          protocol (IP) address in order to provide us with information that helps us learn
          about your browser and operating system.
        </p>
        <p className="m-0">
          <strong className="text-[#0B0B0B]">Email marketing (if applicable):</strong> With
          your permission, we may send you emails about our store, new products, and other
          updates.
        </p>
        <p className="m-0">
          <strong className="text-[#0B0B0B]">Text marketing (if applicable):</strong> With
          your permission, we may send text messages about our store, new products, and
          other updates. Updates include Checkout Reminders. Webhooks will be used to
          trigger the Checkout Reminders messaging system.
        </p>
      </EditorialSection>

      <EditorialSection id="section-2" title="Section 2 – Consent">
        <h3 className="m-0 text-[16px] font-semibold text-[#0B0B0B]">
          How do you get my consent?
        </h3>
        <p className="m-0">
          When you provide us with personal information to complete a transaction, verify
          your credit card, place an order, arrange for a delivery, or return a purchase,
          we imply that you consent to our collecting it and using it for that specific
          reason only.
        </p>
        <p className="m-0">
          If we ask for your personal information for a secondary reason, like marketing,
          we will either ask you directly for your expressed consent, or provide you with
          an opportunity to say no.
        </p>
        <h3 className="m-0 pt-2 text-[16px] font-semibold text-[#0B0B0B]">
          How do I withdraw my consent?
        </h3>
        <p className="m-0">
          If after you opt-in, you change your mind, you may withdraw your consent for us
          to contact you, for the continued collection, use, or disclosure of your
          information, at any time, by contacting us at{' '}
          <TrackedContactLink placement="policy"
            href={SITE_CONTACT_CONFIG.email.href}
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            {SITE_CONTACT_CONFIG.email.displayValue}
          </TrackedContactLink>
          .
        </p>
      </EditorialSection>

      <EditorialSection id="section-3" title="Section 3 – Disclosure">
        <p className="m-0">
          We may disclose your personal information if we are required by law to do so or
          if you violate our Terms of Service.
        </p>
      </EditorialSection>

      <EditorialSection id="section-4" title="Section 4 – Shopify & Payment Standards">
        <p className="m-0">
          Our store has historically utilized Shopify Inc. infrastructure for e-commerce
          services, where data is stored on secure servers behind a firewall.
        </p>
        <h3 className="m-0 pt-2 text-[16px] font-semibold text-[#0B0B0B]">Payment</h3>
        <p className="m-0">
          If you choose a direct payment gateway to complete your purchase, your credit card
          data is encrypted through the Payment Card Industry Data Security Standard
          (PCI-DSS). Your purchase transaction data is stored only as long as is necessary
          to complete your purchase transaction. After that is complete, your purchase
          transaction information is deleted.
        </p>
        <p className="m-0">
          All direct payment gateways adhere to the standards set by PCI-DSS as managed by
          the PCI Security Standards Council, which is a joint effort of brands like Visa,
          Mastercard, American Express, and Discover. PCI-DSS requirements help ensure the
          secure handling of credit card information by our store and its service providers.
        </p>
        <p className="m-0">
          For more insight, you may also read Shopify’s{' '}
          <a
            href="https://www.shopify.com/legal/terms"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            Terms of Service
          </a>{' '}
          or{' '}
          <a
            href="https://www.shopify.com/legal/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            Privacy Statement
          </a>
          .
        </p>
      </EditorialSection>

      <EditorialSection id="section-5" title="Section 5 – Third-Party Services">
        <p className="m-0">
          In general, the third-party providers used by us will only collect, use, and
          disclose your information to the extent necessary to allow them to perform the
          services they provide to us.
        </p>
        <p className="m-0">
          However, certain third-party service providers, such as payment gateways and other
          payment transaction processors, have their own privacy policies in respect to the
          information we are required to provide to them for your purchase-related
          transactions. For these providers, we recommend that you read their privacy
          policies so you can understand the manner in which your personal information will
          be handled by these providers.
        </p>
        <p className="m-0">
          In particular, remember that certain providers may be located in or have
          facilities located in a different jurisdiction than either you or us. If you
          proceed with a transaction involving a third-party service provider, your
          information may become subject to the laws of the jurisdiction(s) in which that
          service provider or its facilities are located. For example, if you are located in
          Canada and your transaction is processed by a payment gateway located in the
          United States, your personal information used in completing that transaction may
          be subject to disclosure under United States legislation, including the Patriot
          Act.
        </p>
        <p className="m-0">
          Once you leave our store’s website or are redirected to a third-party website or
          application, you are no longer governed by this Privacy Policy or our website’s
          Terms of Service.
        </p>
        <h3 className="m-0 pt-2 text-[16px] font-semibold text-[#0B0B0B]">Links</h3>
        <p className="m-0">
          When you click on links on our store, they may direct you away from our site. We
          are not responsible for the privacy practices of other sites and encourage you to
          read their privacy statements.
        </p>
      </EditorialSection>

      <EditorialSection id="section-6" title="Section 6 – Security">
        <p className="m-0">
          To protect your personal information, we take reasonable precautions and follow
          industry best practices to make sure it is not inappropriately lost, misused,
          accessed, disclosed, altered, or destroyed.
        </p>
        <p className="m-0">
          If you provide us with your credit card information, the information is encrypted
          using secure socket layer technology (SSL) and stored with AES-256 encryption.
          Although no method of transmission over the Internet or electronic storage is
          100% secure, we follow all PCI-DSS requirements and implement additional generally
          accepted industry standards.
        </p>
      </EditorialSection>

      <EditorialSection id="section-7" title="Section 7 – Cookies">
        <p className="m-0">
          Below is a reference list of storefront cookies so you can understand what they
          do and choose whether to opt out of cookies in your browser settings.
        </p>
        <div className="w-full overflow-x-auto rounded-xl border border-[#E5E5E5] bg-white">
          <table className="w-full min-w-[560px] border-collapse text-left text-[14px]">
            <thead>
              <tr className="border-b border-[#E5E5E5] bg-[#F8F9FA] text-[11px] font-semibold uppercase tracking-[0.08em] text-[#595959]">
                <th scope="col" className="px-4 py-3">Cookie</th>
                <th scope="col" className="px-4 py-3">Retention</th>
                <th scope="col" className="px-4 py-3">Purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEFEF]">
              {PRIVACY_COOKIES.map((cookie) => (
                <tr key={cookie.name}>
                  <td className="px-4 py-3 font-mono text-[13px] font-medium text-[#0B0B0B] whitespace-nowrap">
                    {cookie.name}
                  </td>
                  <td className="px-4 py-3 text-[13px] text-[#525252] whitespace-nowrap">
                    {cookie.duration}
                  </td>
                  <td className="px-4 py-3 text-[13.5px] leading-[1.55] text-[#404040]">
                    {cookie.purpose}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EditorialSection>

      <EditorialSection id="section-8" title="Section 8 – Age of Consent">
        <p className="m-0">
          By using this site, you represent that you are at least the age of majority in
          your state or province of residence, or that you are the age of majority in your
          state or province of residence and you have given us your consent to allow any of
          your minor dependents to use this site.
        </p>
      </EditorialSection>

      <EditorialSection id="section-9" title="Section 9 – Changes to This Privacy Policy">
        <p className="m-0">
          We reserve the right to modify this privacy policy at any time, so please review
          it frequently. Changes and clarifications will take effect immediately upon their
          posting on the website. If we make material changes to this policy, we will notify
          you here that it has been updated, so that you are aware of what information we
          collect, how we use it, and under what circumstances, if any, we use and/or
          disclose it.
        </p>
        <p className="m-0">
          If our store is acquired or merged with another company, your information may be
          transferred to the new owners so that we may continue to sell products to you.
        </p>
      </EditorialSection>

      <EditorialSection
        id="section-10"
        title="Section 10 – SMS/MMS Mobile Messaging Marketing Program"
      >
        <p className="m-0 font-medium text-[#0B0B0B]">
          Your mobile information will not be shared with third parties or affiliates for
          marketing or promotional purposes. Text messaging originator opt-in data and
          consent will not be shared with any third parties.
        </p>
        <p className="m-0">
          We respect your privacy. We will only use information you provide through the
          Program to transmit your mobile messages and respond to you, if necessary. This
          includes, but is not limited to, sharing information with platform providers,
          phone companies, and other vendors who assist us in the delivery of mobile
          messages.
        </p>
        <p className="m-0">
          We do not sell, rent, loan, trade, lease, or otherwise transfer for profit any
          phone numbers or customer information collected through the Program to any third
          party. Nonetheless, we reserve the right at all times to disclose any information
          as necessary to satisfy any law, regulation, or governmental request, to avoid
          liability, or to protect our rights or property.
        </p>
        <p className="m-0">
          When you complete forms online or otherwise provide us information in connection
          with the Program, you agree to provide accurate, complete, and true information.
          You agree not to use a false or misleading name or a name that you are not
          authorized to use. If, in our sole discretion, we believe that any such
          information is untrue, inaccurate, or incomplete, or you have opted into the
          Program for an ulterior purpose, we may refuse you access to the Program and
          pursue any appropriate legal remedies.
        </p>
        <ul className="m-0 pl-5 space-y-1.5 list-disc marker:text-[#999999]">
          <li>SMS message frequency varies based on your inquiry, order status, and support needs.</li>
          <li>Message and data rates may apply depending on your mobile carrier and plan.</li>
          <li>You may reply STOP to opt out of SMS messages or HELP for help.</li>
          <li>Consent to receive SMS messages is not a condition of purchase.</li>
        </ul>
        <p className="m-0 text-[14px] text-[#595959]">
          For full North American TCPA &amp; opt-in disclosures, see our{' '}
          <Link
            href="/sms-consent"
            prefetch={false}
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            SMS Consent Policy
          </Link>
          .
        </p>
      </EditorialSection>

      <EditorialSection id="section-11" title="Section 11 – Questions and Contact Information">
        <p className="m-0">
          If you would like to access, correct, amend, or delete any personal information
          we have about you, register a complaint, or simply want more information, contact
          our Privacy Compliance Officer at{' '}
          <TrackedContactLink placement="policy"
            href={SITE_CONTACT_CONFIG.email.href}
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            {SITE_CONTACT_CONFIG.email.displayValue}
          </TrackedContactLink>
          .
        </p>
      </EditorialSection>
    </EditorialPageShell>
  )
}
