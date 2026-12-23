import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import * as customerSays from '../src/lib/customer-says.ts'
import * as feedback from '../src/lib/pdp-reviews-qa.ts'
import { component, find } from './cart-component.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

interface VNode {
  type: unknown
  props: Record<string, unknown>
  children?: unknown[]
}

function findAll(tree: unknown, matches: (node: VNode) => boolean, out: VNode[] = []): VNode[] {
  if (!tree || typeof tree !== 'object') return out
  if (Array.isArray(tree)) {
    for (const child of tree) findAll(child, matches, out)
    return out
  }
  const node = tree as VNode
  if (node.props && matches(node)) out.push(node)
  for (const child of node.children ?? []) {
    findAll(child, matches, out)
  }
  return out
}

function text(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (!tree || typeof tree !== 'object') return ''
  if (Array.isArray(tree)) return tree.map(text).join('')
  const node = tree as VNode
  return (node.children ?? []).map(text).join('')
}

function renderCustomCommunity(t: import('node:test').TestContext) {
  const render = component(t, 'pdp/CustomProductCommunityClient', {
    'next/navigation': { useRouter: () => ({ push() {}, refresh() {} }) },
    '@/components/pdp/ProductReviewsQaModals': {
      AskQuestionModal: 'AskQuestionModal',
      ObsidianStars: 'ObsidianStars',
      SolidMediaLightbox: 'SolidMediaLightbox',
      WriteStoreReviewModal: 'WriteStoreReviewModal',
    },
    '@/components/pdp/CustomDepositActionContext': {
      useCustomDepositAction: () => null,
    },
    '@/lib/customer-says': customerSays,
    '@/lib/pdp-reviews-qa': feedback,
    '@/lib/tracking': {
      navigateRespectingPrivacyBoundary() {},
      trackProductInteraction() {},
      trackQuoteOpen() {},
    },
    '@/lib/feedback-auth-session': {
      invalidateFeedbackSessionCache() {},
      probeFeedbackSession: async () => ({ status: 'unauthenticated' }),
      readFeedbackSessionSnapshot: () => ({ status: 'idle' }),
      subscribeSessionChangesWithCache: () => () => {},
    },
    '@/lib/floating-contact-bus': {
      ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX: 320,
      notifyContactMenuOpened() {},
      resolveAnchoredContactPopoverPlacement: () => ({
        placement: 'bottom',
        maxHeightPx: null,
      }),
      subscribeContactMenuOpened: () => () => {},
    },
    '@/lib/custom-product-pricing': {
      isSelfServeDepositEligible: () => false,
      resolveCustomProductPricingDisplay: () => null,
    },
  })

  const props = {
    productId: 'prod_custom_ring_01',
    productHandle: 'iced-out-rose-gold-championship-ring-with-a-mixed-cut-halo',
    initialPage: {
      threads: [
        {
          id: 'qa_hidden_1',
          reviewerName: 'Collector',
          content: 'Can you make this in 14k rose gold?',
          reviewDate: '2026-03-10 00:15:00',
          isOfficial: false,
          media: [],
          children: [],
        },
      ],
      total: 1,
      currentPage: 1,
      maxPages: 1,
    },
    initialStoreReviewsPreview: {
      summary: {
        totalCount: 42,
        ratedSampleCount: 42,
        averageRating: 4.9,
        starCount: 5,
        withMediaCount: 12,
      },
      allReviews: [
        {
          id: 'rev_1',
          reviewerName: 'Marcus T.',
          title: 'Unreal shine',
          content: 'Craftsmanship exceeded expectations.',
          rating: 5,
          reviewDate: '2026-03-08 12:00:00',
          sourcePlatform: 'Instagram',
          media: [],
        },
      ],
      mediaReviews: [],
    },
  }

  return { render: () => render(props) }
}

describe('Custom PDP Reviews-first & hide Comments/Leave a Comment', () => {
  it('sets SHOW_PDP_COMMENTS to false by default', () => {
    assert.equal(feedback.SHOW_PDP_COMMENTS, false)
  })

  it('places #custom-pill-reviews first and active by default while hiding Comments & Leave a Comment', (t) => {
    const { render } = renderCustomCommunity(t)
    const tree = render()

    const tablist = find(tree, (n) => n.props.role === 'tablist')
    const tabs = findAll(tablist, (n) => n.type === 'button' && n.props.role === 'tab')

    assert.deepEqual(
      tabs.map((tab) => ({
        id: tab.props.id,
        label: text(tab).trim(),
        selected: tab.props['aria-selected'],
        tabIndex: tab.props.tabIndex,
      })),
      [
        { id: 'custom-pill-reviews', label: 'Reviews', selected: true, tabIndex: 0 },
        { id: 'custom-pill-how-to-start', label: 'How to Start', selected: false, tabIndex: -1 },
        { id: 'custom-pill-faq', label: 'FAQ', selected: false, tabIndex: -1 },
      ]
    )

    // Default active panel is Reviews
    const reviewsPanel = find(tree, (n) => n.props.id === 'custom-panel-reviews')
    assert.equal(reviewsPanel.props['aria-labelledby'], 'custom-pill-reviews')

    // Comments tab, Comments panel, Leave a Comment pill, and AskQuestionModal are hidden
    assert.equal(findAll(tree, (n) => n.props.id === 'custom-pill-comments').length, 0)
    assert.equal(findAll(tree, (n) => n.props.id === 'custom-panel-comments').length, 0)
    assert.equal(
      findAll(tree, (n) => n.props['data-custom-pdp-pill'] === 'leave-comment').length,
      0
    )
    assert.equal(findAll(tree, (n) => n.type === 'AskQuestionModal').length, 0)
    assert.equal(findAll(tree, (n) => n.type === 'WriteStoreReviewModal').length, 1)

    // Switching to How to Start and FAQ works cleanly
    ;(tabs[1].props.onClick as () => void)()
    const howToStartTree = render()
    assert.equal(findAll(howToStartTree, (n) => n.props.id === 'custom-panel-how-to-start').length, 1)
    assert.equal(findAll(howToStartTree, (n) => n.props.id === 'custom-panel-reviews').length, 0)

    const faqTab = find(howToStartTree, (n) => n.props.id === 'custom-pill-faq')
    ;(faqTab.props.onClick as () => void)()
    const faqTree = render()
    assert.equal(findAll(faqTree, (n) => n.props.id === 'custom-panel-faq').length, 1)
  })

  it('retains Comments & Leave a Comment source code behind SHOW_PDP_COMMENTS with zero backdrop-blur', () => {
    const communitySrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/CustomProductCommunityClient.tsx'),
      'utf8'
    )
    const deferredSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductDeferredSections.tsx'),
      'utf8'
    )
    const modalsSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductReviewsQaModals.tsx'),
      'utf8'
    )

    assert.ok(communitySrc.includes('SHOW_PDP_COMMENTS'))
    assert.ok(communitySrc.includes('id="custom-pill-comments"'))
    assert.ok(communitySrc.includes('id="custom-panel-comments"'))
    assert.ok(communitySrc.includes('Leave a Comment'))
    assert.ok(communitySrc.includes('<AskQuestionModal'))
    assert.ok(modalsSrc.includes('export function AskQuestionModal'))

    for (const [name, src] of [
      ['CustomProductCommunityClient.tsx', communitySrc],
      ['ProductDeferredSections.tsx', deferredSrc],
    ]) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${name} must not introduce backdrop-blur`
      )
    }
  })
})
