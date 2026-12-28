import { PROTECTED_CONTACT_CONFIG } from './contact-config.ts'

export interface LegalSectionItem {
  id: string
  tocLabel: string
  heading: string
  paragraphs: readonly string[]
  subsections?: readonly {
    heading: string
    paragraphs: readonly string[]
  }[]
  bullets?: readonly {
    label?: string
    text: string
  }[]
  orderedItems?: readonly string[]
}

export const REFUND_RETURNS_TOC = [
  { id: 'cancellations', label: 'Cancellations for Custom Designs' },
  { id: 'lost-package', label: 'Lost Package Policy' },
  { id: 'warranty', label: '1.5 Years Warranty' },
  { id: 'repair-scope', label: 'Repair Service Scope' },
  { id: 'refund-methods', label: 'Refund Methods' },
  { id: 'exceptions', label: 'Exceptions' },
] as const

export const TERMS_SECTIONS: readonly LegalSectionItem[] = [
  {
    id: 'overview',
    tocLabel: 'Overview',
    heading: 'Overview',
    paragraphs: [
      'This website/application is operated by Masterpiece Innovation Design Co., Limited for 365d4u / Custom365d. Throughout the website/application, the terms “we”, “us” and “our” refer to 365d4u / Custom365d. 365d4u offers this website/application, including all information, tools and services available from this site to you, the user, conditioned upon your acceptance of all terms, conditions, policies and notices stated here.',
      'By visiting our site and/or purchasing something from us, you engage in our “Service” and agree to be bound by the following terms and conditions (“TERMS AND CONDITIONS”, “Terms”), including those additional terms, conditions and policies referenced herein and/or available by hyperlink. These TERMS AND CONDITIONS apply to all users of the site, including without limitation users who are browsers, vendors, customers, merchants, and/or contributors of content.',
      'Please read these TERMS AND CONDITIONS carefully before accessing or using our website/application. By accessing or using any part of the site, you agree to be bound by these TERMS AND CONDITIONS. If you do not agree to all the terms and conditions of this agreement, then you may not access the website/application or use any services. If these TERMS AND CONDITIONS are considered an offer, acceptance is expressly limited to these TERMS AND CONDITIONS.',
      'Any new features or tools which are added to the current store shall also be subject to the TERMS AND CONDITIONS. You can review the most current version of the TERMS AND CONDITIONS at any time on this page. We reserve the right to update, change or replace any part of these TERMS AND CONDITIONS by posting updates and/or changes to our website/application. It is your responsibility to check this page periodically for changes. Your continued use of or access to the website/application following the posting of any changes constitutes acceptance of those changes.',
    ],
  },
  {
    id: 'section-1',
    tocLabel: 'Section 1 – Online Store Terms',
    heading: 'Section 1 – Online Store Terms',
    paragraphs: [
      'By agreeing to these TERMS AND CONDITIONS, you may not use our products for any illegal or unauthorized purpose nor may you, in the use of the Service, violate any laws in your jurisdiction (including but not limited to copyright laws).',
      'You must not transmit any worms or viruses or any code of a destructive nature.',
      'A breach or violation of any of the Terms will result in an immediate termination of your Services.',
    ],
  },
  {
    id: 'section-2',
    tocLabel: 'Section 2 – General Conditions',
    heading: 'Section 2 – General Conditions',
    paragraphs: [
      'We reserve the right to refuse service to anyone for any reason at any time.',
      'You understand that your content (not including credit card information), may be transferred unencrypted and involve (a) transmissions over various networks; and (b) changes to conform and adapt to technical requirements of connecting networks or devices. Credit card information is always encrypted during transfer over networks.',
      'You agree not to reproduce, duplicate, copy, sell, resell or exploit any portion of the Service, use of the Service, or access to the Service or any contact on the website/application through which the service is provided, without express written permission by us.',
      'The headings used in this agreement are included for convenience only and will not limit or otherwise affect these Terms.',
    ],
  },
  {
    id: 'section-3',
    tocLabel: 'Section 3 – Accuracy of Information',
    heading: 'Section 3 – Accuracy, Completeness and Timeliness of Information',
    paragraphs: [
      'The material on this site is provided for general information only and should not be relied upon or used as the sole basis for making decisions without consulting primary, more accurate, more complete or more timely sources of information. Any reliance on the material on this site is at your own risk.',
      'This site may contain certain historical information. Historical information, necessarily, is not current and is provided for your reference only. We reserve the right to modify the contents of this site at any time, but we have no obligation to update any information on our site. You agree that it is your responsibility to monitor changes to our site.',
    ],
  },
  {
    id: 'section-4',
    tocLabel: 'Section 4 – Service & Prices',
    heading: 'Section 4 – Modifications to the Service and Prices',
    paragraphs: [
      'Prices for our products are subject to change without notice.',
      'We reserve the right at any time to modify or discontinue the Service (or any part or content thereof) without notice at any time.',
    ],
  },
  {
    id: 'section-5',
    tocLabel: 'Section 5 – Products or Services',
    heading: 'Section 5 – Products or Services (if applicable)',
    paragraphs: [
      'Certain products or services may be available exclusively online through the website/application. These products or services may have limited quantities and are subject to return or exchange only according to our Return Policy.',
      'We have made every effort to display as accurately as possible the colors and images of our products that appear at the store. We cannot guarantee that your computer monitor’s display of any color will be accurate.',
      'We reserve the right, but are not obligated, to limit the sales of our products or Services to any person, geographic region or jurisdiction. We may exercise this right on a case-by-case basis. We reserve the right to limit the quantities of any products or services that we offer. We reserve the right to discontinue any product at any time. Any offer for any product or service made on this site is void where prohibited.',
    ],
  },
  {
    id: 'section-6',
    tocLabel: 'Section 6 – Billing & Account Info',
    heading: 'Section 6 – Accuracy of Billing and Account Information',
    paragraphs: [
      'We reserve the right to refuse any order you place with us. We may, in our sole discretion, limit or cancel quantities purchased per person, per household or per order. These restrictions may include orders placed by or under the same customer account, the same credit card, and/or orders that use the same billing and/or shipping address. In the event that we make a change to or cancel an order, we may attempt to notify you by contacting the e-mail and/or billing address/phone number provided at the time the order was made. We reserve the right to limit or prohibit orders that, in our sole judgment, appear to be placed by dealers, resellers or distributors.',
      'You agree to provide current, complete and accurate purchase and account information for all purchases made at our store. You agree to promptly update your account and other information, including your email address and credit card numbers and expiration dates, so that we can complete your transactions and contact you as needed.',
      'For more details, please review our Return Policy.',
    ],
  },
  {
    id: 'section-7',
    tocLabel: 'Section 7 – Optional Tools',
    heading: 'Section 7 – Optional Tools',
    paragraphs: [
      'We may provide you with access to third-party tools over which we neither monitor nor have any control nor input.',
      'You acknowledge and agree that we provide access to such tools “as is” and “as available” without any warranties, representations or conditions of any kind and without any endorsement. We shall have no liability whatsoever arising from or relating to your use of optional third-party tools.',
      'Any use by you of optional tools offered through the site is entirely at your own risk and discretion and you should ensure that you are familiar with and approve of the terms on which tools are provided by the relevant third-party provider(s).',
      'We may also, in the future, offer new services and/or features through the website/application (including the release of new tools and resources). Such new features and/or services shall also be subject to these TERMS AND CONDITIONS.',
    ],
  },
  {
    id: 'section-8',
    tocLabel: 'Section 8 – Third-Party Links',
    heading: 'Section 8 – Third-Party Links',
    paragraphs: [
      'Certain content, products and services available via our Service may include materials from third-parties.',
      'Third-party links on this site may direct you to third-party websites that are not affiliated with us. We are not responsible for examining or evaluating the content or accuracy and we do not warrant and will not have any liability or responsibility for any third-party materials or websites, or for any other materials, products, or services of third-parties.',
      'We are not liable for any harm or damages related to the purchase or use of goods, services, resources, content, or any other transactions made in connection with any third-party websites. Please review carefully the third-party’s policies and practices and make sure you understand them before you engage in any transaction. Complaints, claims, concerns, or questions regarding third-party products should be directed to the third-party.',
    ],
  },
  {
    id: 'section-9',
    tocLabel: 'Section 9 – User Comments & Submissions',
    heading: 'Section 9 – User Comments, Feedback and Other Submissions',
    paragraphs: [
      'If, at our request, you send certain specific submissions (for example contest entries) or without a request from us you send creative ideas, suggestions, proposals, plans, or other materials, whether online, by email, by postal mail, or otherwise (collectively, ‘comments’), you agree that we may, at any time, without restriction, edit, copy, publish, distribute, translate and otherwise use in any medium any comments that you forward to us. We are and shall be under no obligation (1) to maintain any comments in confidence; (2) to pay compensation for any comments; or (3) to respond to any comments.',
      'We may, but have no obligation to, monitor, edit or remove content that we determine in our sole discretion are unlawful, offensive, threatening, libelous, defamatory, pornographic, obscene or otherwise objectionable or violates any party’s intellectual property or these TERMS AND CONDITIONS.',
      'You agree that your comments will not violate any right of any third-party, including copyright, trademark, privacy, personality or other personal or proprietary right. You further agree that your comments will not contain libelous or otherwise unlawful, abusive or obscene material, or contain any computer virus or other malware that could in any way affect the operation of the Service or any related website/application. You may not use a false e-mail address, pretend to be someone other than yourself, or otherwise mislead us or third-parties as to the origin of any comments. You are solely responsible for any comments you make and their accuracy. We take no responsibility and assume no liability for any comments posted by you or any third-party.',
    ],
  },
  {
    id: 'section-10',
    tocLabel: 'Section 10 – Personal Information',
    heading: 'Section 10 – Personal Information',
    paragraphs: [
      'Your submission of personal information through the store is governed by our Privacy Policy.',
    ],
  },
  {
    id: 'messaging-terms',
    tocLabel: 'SMS / WhatsApp Messaging Terms',
    heading: 'SMS / WhatsApp Messaging Terms',
    paragraphs: [
      'When you initiate a conversation with us via WhatsApp or SMS, we may reply regarding that specific inquiry. Ongoing SMS messages from 365d4u regarding custom jewelry orders, design updates, shipping notifications, and customer support are sent only when you explicitly opt in on our SMS Consent page. SMS consent is optional and is not a condition of purchase or service.',
    ],
    bullets: [
      {
        label: 'Message purpose',
        text: 'Messages may include custom jewelry quotes, design previews, 3D mock-up updates, production updates, payment reminders, shipping updates, and after-sales support.',
      },
      {
        label: 'Message frequency',
        text: 'Message frequency varies based on your inquiry, order status, and support needs.',
      },
      {
        label: 'Opt-out',
        text: 'Reply STOP to opt out of SMS messages. For WhatsApp, you may ask us to stop messaging you or use WhatsApp’s built-in blocking controls.',
      },
      {
        label: 'Help',
        text: `Reply HELP for help, email ${PROTECTED_CONTACT_CONFIG.email.displayValue}, text us via iMessage / SMS at ${PROTECTED_CONTACT_CONFIG.imessageSms.displayValue}, or message us on WhatsApp at ${PROTECTED_CONTACT_CONFIG.whatsapp.displayValue}.`,
      },
      {
        label: 'Fees',
        text: 'Message and data rates may apply depending on your mobile carrier and plan.',
      },
      {
        label: 'Privacy',
        text: 'Your use of our messaging channels is also governed by our Privacy Policy and SMS Consent Policy.',
      },
    ],
  },
  {
    id: 'section-11',
    tocLabel: 'Section 11 – Errors & Omissions',
    heading: 'Section 11 – Errors, Inaccuracies and Omissions',
    paragraphs: [
      'Occasionally there may be information on our site or in the Service that contains typographical errors, inaccuracies or omissions that may relate to product descriptions, pricing, promotions, offers, product shipping charges, transit times and availability. We reserve the right to correct any errors, inaccuracies or omissions, and to change or update information or cancel orders if any information in the Service or on any related website/application is inaccurate at any time without prior notice (including after you have submitted your order).',
      'We undertake no obligation to update, amend or clarify information in the Service or on any related website/application, including without limitation, pricing information, except as required by law. No specified update or refresh date applied in the Service or on any related website/application should be taken to indicate that all information in the Service or on any related website/application has been modified or updated.',
    ],
  },
  {
    id: 'section-12',
    tocLabel: 'Section 12 – Prohibited Uses',
    heading: 'Section 12 – Prohibited Uses',
    paragraphs: [
      'In addition to other prohibitions as set forth in the TERMS AND CONDITIONS, you are prohibited from using the site or its content: (a) for any unlawful purpose; (b) to solicit others to perform or participate in any unlawful acts; (c) to violate any international or UK’s regulations, rules, laws, or local ordinances; (d) to infringe upon or violate our intellectual property rights or the intellectual property rights of others; (e) to harass, abuse, insult, harm, defame, slander, disparage, intimidate, or discriminate based on gender, sexual orientation, religion, ethnicity, race, age, national origin, or disability; (f) to submit false or misleading information; (g) to upload or transmit viruses or any other type of malicious code that will or may be used in any way that will affect the functionality or operation of the Service or of any related website/application, other websites, or the Internet; (h) to collect or track the personal information of others; (i) to spam, phish, pharm, pretext, spider, crawl, or scrape; (j) for any obscene or immoral purpose; or (k) to interfere with or circumvent the security features of the Service or any related website/application, other websites, or the Internet. We reserve the right to terminate your use of the Service or any related website/application for violating any of the prohibited uses.',
    ],
  },
  {
    id: 'section-13',
    tocLabel: 'Section 13 – Warranties & Liability',
    heading: 'Section 13 – Disclaimer of Warranties; Limitation of Liability',
    paragraphs: [
      'You agree that from time to time we may remove the service for indefinite periods of time or cancel the service at any time, without notice to you.',
      'You expressly agree that your use of, or inability to use, the service is at your sole risk. The service and all products and services delivered to you through the service are (except as expressly stated by us) provided ‘as is’ and ‘as available’ for your use, without any representation, warranties or conditions of any kind, either express or implied, including all implied warranties or conditions of merchantability, merchantable quality, fitness for a particular purpose, durability, title, and non-infringement.',
      'In no case shall we, our directors, officers, employees, affiliates, agents, contractors, interns, suppliers, service providers or licensors be liable for any injury, loss, claim, or any direct, indirect, incidental, punitive, special, or consequential damages of any kind, including, without limitation lost profits, lost revenue, lost savings, loss of data, replacement costs, or any similar damages, whether based in contract, tort (including negligence), strict liability or otherwise, arising from your use of any of the service or any products procured using the service, or for any other claim related in any way to your use of the service or any product, including, but not limited to, any errors or omissions in any content, or any loss or damage of any kind incurred as a result of the use of the service or any content (or product) posted, transmitted, or otherwise made available via the service, even if advised of their possibility. Because some states or jurisdictions do not allow the exclusion or the limitation of liability for consequential or incidental damages, in such states or jurisdictions, our liability shall be limited to the maximum extent permitted by law.',
    ],
  },
  {
    id: 'section-14',
    tocLabel: 'Section 14 – Indemnification',
    heading: 'Section 14 – Indemnification',
    paragraphs: [
      'You agree to indemnify, defend and hold harmless us and our parent, subsidiaries, affiliates, partners, officers, directors, agents, contractors, licensors, service providers, subcontractors, suppliers, interns and employees, harmless from any claim or demand, including reasonable attorneys’ fees, made by any third-party due to or arising out of your breach of these TERMS AND CONDITIONS or the documents they incorporate by reference, or your violation of any law or the rights of a third-party.',
    ],
  },
  {
    id: 'section-15',
    tocLabel: 'Section 15 – Severability',
    heading: 'Section 15 – Severability',
    paragraphs: [
      'In the event that any provision of these TERMS AND CONDITIONS is determined to be unlawful, void or unenforceable, such provision shall nonetheless be enforceable to the fullest extent permitted by applicable law, and the unenforceable portion shall be deemed to be severed from these TERMS AND CONDITIONS, such determination shall not affect the validity and enforceability of any other remaining provisions.',
    ],
  },
  {
    id: 'section-16',
    tocLabel: 'Section 16 – Termination',
    heading: 'Section 16 – Termination',
    paragraphs: [
      'The obligations and liabilities of the parties incurred prior to the termination date shall survive the termination of this agreement for all purposes.',
      'These TERMS AND CONDITIONS are effective unless and until terminated by either you or us. You may terminate these TERMS AND CONDITIONS at any time by notifying us that you no longer wish to use our Services, or when you cease using our site.',
      'If in our sole judgment you fail, or we suspect that you have failed, to comply with any term or provision of these TERMS AND CONDITIONS, we also may terminate this agreement at any time without notice and you will remain liable for all amounts due up to and including the date of termination; and/or accordingly may deny you access to our Services (or any part thereof).',
    ],
  },
  {
    id: 'section-17',
    tocLabel: 'Section 17 – Entire Agreement',
    heading: 'Section 17 – Entire Agreement',
    paragraphs: [
      'The failure of us to exercise or enforce any right or provision of these TERMS AND CONDITIONS shall not constitute a waiver of such right or provision.',
      'These TERMS AND CONDITIONS and any policies or operating rules posted by us on this site or in respect to The Service constitutes the entire agreement and understanding between you and us and govern your use of the Service, superseding any prior or contemporaneous agreements, communications and proposals, whether oral or written, between you and us (including, but not limited to, any prior versions of the TERMS AND CONDITIONS).',
      'Any ambiguities in the interpretation of these TERMS AND CONDITIONS shall not be construed against the drafting party.',
    ],
  },
  {
    id: 'section-18',
    tocLabel: 'Section 18 – Changes to Terms',
    heading: 'Section 18 – Changes to Terms and Conditions',
    paragraphs: [
      'You can review the most current version of the TERMS AND CONDITIONS at any time at this page.',
      'We reserve the right, at our sole discretion, to update, change or replace any part of these TERMS AND CONDITIONS by posting updates and changes to our website/application. It is your responsibility to check our website/application periodically for changes. Your continued use of or access to our website/application or the Service following the posting of any changes to these TERMS AND CONDITIONS constitutes acceptance of those changes.',
    ],
  },
] as const

export const PRIVACY_COOKIES = [
  {
    name: '_session_id',
    duration: 'Sessional',
    purpose: 'Unique token that allows the store platform to store information about your session (referrer, landing page, etc.).',
  },
  {
    name: '_shopify_visit',
    duration: '30 minutes from last visit',
    purpose: 'No data held; used by the website provider’s internal stats tracker to record the number of visits.',
  },
  {
    name: '_shopify_uniq',
    duration: 'Midnight (relative to visitor) of next day',
    purpose: 'No data held; counts the number of visits to a store by a single customer.',
  },
  {
    name: 'cart',
    duration: 'Persistent for 2 weeks',
    purpose: 'Unique token that stores information about the contents of your cart.',
  },
  {
    name: '_secure_session_id',
    duration: 'Sessional',
    purpose: 'Unique token used for secure storefront sessions.',
  },
  {
    name: 'storefront_digest',
    duration: 'Indefinite',
    purpose: 'Unique token used to determine whether the current visitor has access if the shop is password-protected.',
  },
] as const

export const PRIVACY_TOC = [
  { id: 'section-1', label: 'Section 1 – What Do We Do With Your Information?' },
  { id: 'section-2', label: 'Section 2 – Consent' },
  { id: 'section-3', label: 'Section 3 – Disclosure' },
  { id: 'section-4', label: 'Section 4 – Platform & Payment' },
  { id: 'section-5', label: 'Section 5 – Third-Party Services' },
  { id: 'section-6', label: 'Section 6 – Security' },
  { id: 'section-7', label: 'Section 7 – Cookies' },
  { id: 'section-8', label: 'Section 8 – Age of Consent' },
  { id: 'section-9', label: 'Section 9 – Changes to This Policy' },
  { id: 'section-10', label: 'Section 10 – SMS/MMS Mobile Messaging' },
  { id: 'section-11', label: 'Section 11 – Questions & Contact Info' },
] as const

export const SMS_CONSENT_DISCLOSURES = [
  {
    label: 'Program Scope & Purpose',
    detail:
      'If you explicitly opt in, you may receive SMS updates from 365D4U regarding your custom jewelry orders, design previews, 3D mock-ups, production progress, shipping notifications, and customer support. Initiating a direct support conversation via WhatsApp or SMS applies only to replies for that inquiry.',
  },
  {
    label: 'Voluntary Opt-In (Not a Condition of Purchase)',
    detail:
      'SMS consent is optional and is not a condition of purchase or service. You may submit your contact details or place an order without agreeing to receive SMS messages; ongoing order, design, and shipping SMS updates are sent only if you explicitly check the SMS opt-in box.',
  },
  {
    label: 'Message Frequency & Carrier Rates',
    detail:
      'Message frequency varies based on your inquiry, order status, and support needs. Msg & data rates may apply depending on your mobile carrier and plan.',
  },
  {
    label: 'Opt-Out & Help Commands',
    detail: `Reply STOP to opt out of SMS messages at any time. Reply HELP for help, email ${PROTECTED_CONTACT_CONFIG.email.displayValue}, text us via iMessage / SMS at ${PROTECTED_CONTACT_CONFIG.imessageSms.displayValue}, or message us on WhatsApp at ${PROTECTED_CONTACT_CONFIG.whatsapp.displayValue}.`,
  },
  {
    label: 'Strict No Third-Party Sharing Guarantee',
    detail:
      'Your mobile information will not be shared with third parties or affiliates for marketing or promotional purposes. Text messaging originator opt-in data and consent will not be shared with any third parties.',
  },
] as const
