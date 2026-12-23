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

function renderCustomCommunity(
  t: import('node:test').TestContext,
  options?: {
    threads?: Array<{
      id: string
      reviewerName: string
      content: string
      reviewDate: string | null
      isOfficial: boolean
      media: never[]
      children: never[]
    }>
    total?: number
    loadError?: boolean
    sessionSnapshot?: {
      status: 'idle' | 'authenticated' | 'unauthenticated'
      accountKey?: string | null
      prefill?: { name: string; email: string } | null
    }
    onNavigate?: (href: string) => void
  }
) {
  const navigated: string[] = []
  const sessionSnapshot = options?.sessionSnapshot ?? {
    status: 'authenticated',
    accountKey: 'id:cust_1',
    prefill: { name: 'Alex', email: 'alex@example.com' },
  }

  const render = component(t, 'pdp/CustomProductCommunityClient', {
    'next/navigation': {
      useRouter: () => ({
        push(href: string) {
          navigated.push(href)
          options?.onNavigate?.(href)
        },
        refresh() {},
      }),
    },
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
      navigateRespectingPrivacyBoundary(href: string, fn: (h: string) => void) {
        fn(href)
      },
      trackProductInteraction() {},
      trackQuoteOpen() {},
    },
    '@/lib/feedback-auth-session': {
      invalidateFeedbackSessionCache() {},
      probeFeedbackSession: async () => sessionSnapshot,
      readFeedbackSessionSnapshot: () => sessionSnapshot,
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

  const threads = options?.threads ?? [
    {
      id: 'qa_visible_1',
      reviewerName: 'Collector',
      content: 'Can you make this in 14k rose gold?',
      reviewDate: '2026-03-10 00:15:00',
      isOfficial: false,
      media: [],
      children: [],
    },
  ]

  const props = {
    productId: 'prod_custom_ring_01',
    productHandle: 'iced-out-rose-gold-championship-ring-with-a-mixed-cut-halo',
    loadError: options?.loadError ?? false,
    initialPage: {
      threads,
      total: options?.total ?? threads.length,
      currentPage: 1,
      maxPages: threads.length > 0 ? 1 : 0,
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

  return { render: () => render(props), navigated }
}

describe('Item 575: Custom PDP Reviews-first, Comments last, Leave a Comment above Comments list', () => {
  it('enables SHOW_PDP_COMMENTS by default', () => {
    assert.equal(feedback.SHOW_PDP_COMMENTS, true)
  })

  it('places Reviews first and active by default, Comments strictly last, and removes Leave a Comment from the top pill bar', (t) => {
    const { render } = renderCustomCommunity(t)
    const tree = render()

    const pillBar = find(tree, (n) => n.props['data-testid'] === 'custom-pdp-pill-bar')
    const tablist = find(pillBar, (n) => n.props.role === 'tablist')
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
        { id: 'custom-pill-comments', label: 'Comments (1)', selected: false, tabIndex: -1 },
      ]
    )

    // No standalone Leave a Comment pill anywhere in the top pill bar
    assert.equal(
      findAll(pillBar, (n) => n.props['data-custom-pdp-pill'] === 'leave-comment').length,
      0
    )
    assert.equal(
      findAll(pillBar, (n) => n.type === 'button' && /Leave a Comment/i.test(text(n))).length,
      0
    )

    // Default active panel is Reviews; Comments panel and Leave a Comment button are not mounted yet
    const reviewsPanel = find(tree, (n) => n.props.id === 'custom-panel-reviews')
    assert.equal(reviewsPanel.props['aria-labelledby'], 'custom-pill-reviews')
    assert.equal(findAll(tree, (n) => n.props.id === 'custom-panel-comments').length, 0)
    assert.equal(
      findAll(tree, (n) => n.props['data-custom-pdp-leave-comment'] === 'true').length,
      0
    )

    // AskQuestionModal and WriteStoreReviewModal are both mounted (closed initially)
    const askModalInitial = find(tree, (n) => n.type === 'AskQuestionModal')
    assert.equal(askModalInitial.props.open, false)
    assert.equal(findAll(tree, (n) => n.type === 'WriteStoreReviewModal').length, 1)
  })

  it('renders Leave a Comment directly above the comments list when Comments tab is clicked and opens AskQuestionModal on click', (t) => {
    const { render } = renderCustomCommunity(t)
    const initialTree = render()

    const commentsTab = find(initialTree, (n) => n.props.id === 'custom-pill-comments')
    ;(commentsTab.props.onClick as () => void)()
    const commentsTree = render()

    const commentsPanel = find(commentsTree, (n) => n.props.id === 'custom-panel-comments') as VNode
    assert.ok(commentsPanel)
    assert.equal(commentsPanel.props['aria-labelledby'], 'custom-pill-comments')

    // Verify Leave a Comment toolbar appears strictly BEFORE the comments list in DOM order
    const panelChildren = (commentsPanel.children ?? []).filter(
      (child: unknown): child is VNode =>
        Boolean(child && typeof child === 'object' && 'props' in (child as object))
    )
    const actionBarIdx = panelChildren.findIndex(
      (c: VNode) => c.props['data-custom-pdp-comments-action-bar'] === 'true'
    )
    const listIdx = panelChildren.findIndex(
      (c: VNode) => c.props['data-custom-pdp-comments-list'] === 'true'
    )
    assert.ok(actionBarIdx >= 0, 'Expected comments action bar inside #custom-panel-comments')
    assert.ok(listIdx > actionBarIdx, 'Expected Leave a Comment action bar strictly above the comments list')

    const leaveButtons = findAll(
      commentsPanel,
      (n) => n.type === 'button' && /Leave a Comment/i.test(text(n))
    )
    assert.equal(leaveButtons.length, 1, 'Expected exactly one Leave a Comment button in Comments panel')
    const leaveBtn = leaveButtons[0]
    assert.equal(leaveBtn.props['data-custom-pdp-leave-comment'], 'true')
    assert.equal(leaveBtn.props['data-pdp-ask-question-trigger'], 'true')

    // Clicking Leave a Comment opens AskQuestionModal (authenticated session)
    ;(leaveBtn.props.onClick as (e: { currentTarget: HTMLElement }) => void)({
      currentTarget: {} as unknown as HTMLElement,
    })
    const modalOpenTree = render()
    const askModal = find(modalOpenTree, (n) => n.type === 'AskQuestionModal')
    assert.equal(askModal.props.open, true)
    assert.equal(askModal.props.replyTarget, null)
  })

  it('renders a single Leave a Comment button above the empty comments state and triggers AskQuestionModal', (t) => {
    const { render } = renderCustomCommunity(t, { threads: [], total: 0 })
    const initialTree = render()

    const commentsTab = find(initialTree, (n) => n.props.id === 'custom-pill-comments')
    assert.equal(text(commentsTab).trim(), 'Comments (0)')
    ;(commentsTab.props.onClick as () => void)()
    const emptyCommentsTree = render()

    const commentsPanel = find(emptyCommentsTree, (n) => n.props.id === 'custom-panel-comments') as VNode
    const panelChildren = (commentsPanel.children ?? []).filter(
      (child: unknown): child is VNode =>
        Boolean(child && typeof child === 'object' && 'props' in (child as object))
    )
    const actionBarIdx = panelChildren.findIndex(
      (c: VNode) => c.props['data-custom-pdp-comments-action-bar'] === 'true'
    )
    const emptyBoxIdx = panelChildren.findIndex(
      (c: VNode) => c.props['data-custom-pdp-comments-empty'] === 'true'
    )
    assert.ok(actionBarIdx >= 0)
    assert.ok(emptyBoxIdx > actionBarIdx, 'Expected Leave a Comment button above empty comments state')

    const leaveButtons = findAll(
      commentsPanel,
      (n) => n.type === 'button' && /Leave a Comment/i.test(text(n))
    )
    assert.equal(leaveButtons.length, 1, 'Empty state must not duplicate Leave a Comment button')

    ;(leaveButtons[0].props.onClick as (e: { currentTarget: HTMLElement }) => void)({
      currentTarget: {} as unknown as HTMLElement,
    })
    const modalOpenTree = render()
    const askModal = find(modalOpenTree, (n) => n.type === 'AskQuestionModal')
    assert.equal(askModal.props.open, true)
  })

  it('redirects unauthenticated Leave a Comment click to login with open=question return intent', (t) => {
    const { render, navigated } = renderCustomCommunity(t, {
      sessionSnapshot: { status: 'unauthenticated' },
    })
    const initialTree = render()
    const commentsTab = find(initialTree, (n) => n.props.id === 'custom-pill-comments')
    ;(commentsTab.props.onClick as () => void)()
    const commentsTree = render()

    const leaveBtn = find(
      commentsTree,
      (n) => n.props['data-custom-pdp-leave-comment'] === 'true'
    )
    ;(leaveBtn.props.onClick as (e: { currentTarget: HTMLElement }) => void)({
      currentTarget: {} as unknown as HTMLElement,
    })
    assert.equal(navigated.length, 1)
    assert.ok(
      navigated[0].includes('/account/login?next=') && navigated[0].includes('open%3Dquestion'),
      `Expected login redirect with open=question intent, got ${navigated[0]}`
    )
  })

  it('matches CustomProductCommunitySkeleton pill count (4 pills) and preserves zero backdrop-blur', (t) => {
    const renderSkeleton = component(
      t,
      'pdp/ProductDeferredSections',
      {
        '@/components/pdp/CustomProductCommunityClient': {
          CustomProductCommunityClient: 'CustomProductCommunityClient',
        },
        '@/components/pdp/ProductDiscussionClient': {
          ProductDiscussionClient: 'ProductDiscussionClient',
        },
        '@/components/pdp/ProductPoliciesAccordion': {
          ProductPoliciesAccordion: 'ProductPoliciesAccordion',
        },
        '@/lib/pdp-reviews-qa': feedback,
      },
      'CustomProductCommunitySkeleton'
    )

    const skeletonTree = renderSkeleton()
    const pillBar = (skeletonTree.children ?? [])[0] as VNode
    const pillPlaceholders = findAll(
      pillBar,
      (n) => n.type === 'div' && typeof n.props.style === 'object' && n.props.style !== null
    )
    assert.equal(pillPlaceholders.length, 4, 'Skeleton should render 4 pill placeholders matching Reviews, How to Start, FAQ, Comments')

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

    for (const [name, src] of [
      ['CustomProductCommunityClient.tsx', communitySrc],
      ['ProductDeferredSections.tsx', deferredSrc],
      ['ProductReviewsQaModals.tsx', modalsSrc],
    ]) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${name} must not introduce backdrop-blur`
      )
    }
  })
})
