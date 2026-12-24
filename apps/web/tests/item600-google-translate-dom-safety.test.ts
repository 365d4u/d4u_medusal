import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React, { act } from 'react'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

/**
 * Minimal W3C-faithful DOM node hierarchy strictly enforcing Chrome's
 * `NotFoundError` invariants on `removeChild` and `insertBefore`, so React 19's
 * real `react-dom/client` commit phase executes against realistic Google
 * Translate `<font>` text-node wrapping.
 */
class FakeNode {
  nodeType: number
  nodeName: string
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  ownerDocument: FakeDocument
  _nodeValue: string | null = null

  constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }

  get nodeValue(): string | null {
    return this._nodeValue
  }

  set nodeValue(val: string | null) {
    this._nodeValue = val === null ? null : String(val)
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }

  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null
  }

  get textContent(): string {
    if (this.nodeType === 3) return this._nodeValue ?? ''
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(val: string) {
    for (const child of this.childNodes) {
      child.parentNode = null
    }
    this.childNodes = []
    if (val !== '') {
      const text = this.ownerDocument.createTextNode(val)
      this.appendChild(text)
    }
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.parentNode) {
      child.parentNode.removeChild(child)
    }
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(newNode: FakeNode, refNode: FakeNode | null): FakeNode {
    if (refNode === null || refNode === undefined) {
      return this.appendChild(newNode)
    }
    const idx = this.childNodes.indexOf(refNode)
    if (idx === -1) {
      throw new DOMException(
        "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
        'NotFoundError'
      )
    }
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode)
    }
    newNode.parentNode = this
    this.childNodes.splice(idx, 0, newNode)
    return newNode
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.childNodes.indexOf(child)
    if (idx === -1) {
      throw new DOMException(
        "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
        'NotFoundError'
      )
    }
    this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  replaceChild(newChild: FakeNode, oldChild: FakeNode): FakeNode {
    const idx = this.childNodes.indexOf(oldChild)
    if (idx === -1) {
      throw new DOMException(
        "Failed to execute 'replaceChild' on 'Node': The node to be replaced is not a child of this node.",
        'NotFoundError'
      )
    }
    if (newChild.parentNode) {
      newChild.parentNode.removeChild(newChild)
    }
    oldChild.parentNode = null
    newChild.parentNode = this
    this.childNodes[idx] = newChild
    return oldChild
  }
}

class FakeElement extends FakeNode {
  tagName: string
  namespaceURI: string
  attributes = new Map<string, string>()
  style: Record<string, string> = {}
  disabled = false
  className = ''

  constructor(
    tagName: string,
    ownerDocument: FakeDocument,
    namespaceURI = 'http://www.w3.org/1999/xhtml'
  ) {
    const upper =
      namespaceURI === 'http://www.w3.org/1999/xhtml'
        ? tagName.toUpperCase()
        : tagName
    super(1, upper, ownerDocument)
    this.tagName = upper
    this.namespaceURI = namespaceURI
  }

  setAttribute(name: string, value: string): void {
    const str = String(value)
    this.attributes.set(name, str)
    if (name === 'class') this.className = str
    if (name === 'disabled') this.disabled = true
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
    if (name === 'class') this.className = ''
    if (name === 'disabled') this.disabled = false
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

class FakeText extends FakeNode {
  constructor(data: string, ownerDocument: FakeDocument) {
    super(3, '#text', ownerDocument)
    this._nodeValue = String(data)
  }

  get data(): string {
    return this._nodeValue ?? ''
  }

  set data(val: string) {
    this._nodeValue = String(val)
  }
}

class FakeComment extends FakeNode {
  constructor(data: string, ownerDocument: FakeDocument) {
    super(8, '#comment', ownerDocument)
    this._nodeValue = String(data)
  }
}

class FakeIFrameElement extends FakeElement {}

class FakeDocument extends FakeNode {
  documentElement: FakeElement
  body: FakeElement
  activeElement: FakeElement | null
  defaultView: Record<string, unknown>

  constructor() {
    super(9, '#document', null as unknown as FakeDocument)
    this.ownerDocument = this
    this.documentElement = new FakeElement('html', this)
    this.body = new FakeElement('body', this)
    this.activeElement = this.body
    this.documentElement.appendChild(this.body)
    this.appendChild(this.documentElement)
    this.defaultView = {
      document: this,
      Node: FakeNode,
      Element: FakeElement,
      HTMLElement: FakeElement,
      HTMLIFrameElement: FakeIFrameElement,
      SVGElement: FakeElement,
      Text: FakeText,
      navigator: { userAgent: 'node-test' },
      addEventListener() {},
      removeEventListener() {},
    }
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this)
  }

  createElementNS(ns: string, tagName: string): FakeElement {
    return new FakeElement(tagName, this, ns)
  }

  createTextNode(data: string): FakeText {
    return new FakeText(data, this)
  }

  createComment(data: string): FakeComment {
    return new FakeComment(data, this)
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

/**
 * Simulates Chrome Google Translate wrapping every visible text node inside
 * `<font><font>...</font></font>`, detaching the original `#text` node from
 * React's parent element.
 */
function simulateGoogleTranslateWrap(root: FakeNode, doc: FakeDocument): void {
  const snapshot = [...root.childNodes]
  for (const child of snapshot) {
    if (child.nodeType === 3) {
      const text = child.nodeValue ?? ''
      if (text.trim().length === 0) continue
      if (root instanceof FakeElement && root.tagName === 'FONT') continue
      const outer = doc.createElement('font')
      const inner = doc.createElement('font')
      inner.appendChild(doc.createTextNode(`[ZH] ${text}`))
      outer.appendChild(inner)
      root.replaceChild(outer, child)
    } else if (child.nodeType === 1) {
      if (child instanceof FakeElement && child.tagName === 'FONT') continue
      simulateGoogleTranslateWrap(child, doc)
    }
  }
}

async function withFakeDom<T>(
  fn: (env: {
    doc: FakeDocument
    container: FakeElement
    createRoot: typeof import('react-dom/client').createRoot
  }) => Promise<T>
): Promise<T> {
  const prevGlobal = globalThis as Record<string, unknown>
  const prevWindow = prevGlobal.window
  const prevDocument = prevGlobal.document
  const prevActEnv = prevGlobal.IS_REACT_ACT_ENVIRONMENT

  const doc = new FakeDocument()
  const container = doc.createElement('div')
  doc.body.appendChild(container)

  prevGlobal.window = doc.defaultView
  prevGlobal.document = doc
  prevGlobal.IS_REACT_ACT_ENVIRONMENT = true

  try {
    const { createRoot } = await import('react-dom/client')
    return await fn({ doc, container, createRoot })
  } finally {
    prevGlobal.window = prevWindow
    prevGlobal.document = prevDocument
    prevGlobal.IS_REACT_ACT_ENVIRONMENT = prevActEnv
  }
}

describe('Item 600: Google Translate DOM mutation safety (removeChild / insertBefore)', () => {
  it('reproduces the legacy bare-text Fragment removeChild crash and proves the keyed <span> load-more button survives Google Translate', async () => {
    await withFakeDom(async ({ doc, container, createRoot }) => {
      // 1. Legacy pattern: bare text inside Fragment toggled back to bare string
      function LegacyLoadMoreButton({ loadingMore }: { loadingMore: boolean }) {
        return React.createElement(
          'button',
          { type: 'button', disabled: loadingMore },
          loadingMore
            ? React.createElement(
                React.Fragment,
                null,
                React.createElement('svg', { 'aria-hidden': 'true' }),
                'Loading more…'
              )
            : 'Load more designs'
        )
      }

      const legacyHost = doc.createElement('div')
      container.appendChild(legacyHost)
      const legacyRoot = createRoot(legacyHost as unknown as HTMLElement)

      await act(async () => {
        legacyRoot.render(React.createElement(LegacyLoadMoreButton, { loadingMore: true }))
      })
      simulateGoogleTranslateWrap(legacyHost, doc)

      let legacyErr: unknown = null
      try {
        await act(async () => {
          legacyRoot.render(React.createElement(LegacyLoadMoreButton, { loadingMore: false }))
        })
      } catch (err) {
        legacyErr = err
      }
      assert.ok(
        legacyErr instanceof DOMException && legacyErr.name === 'NotFoundError',
        `Expected legacy pattern to throw NotFoundError on removeChild, got: ${String(legacyErr)}`
      )

      // 2. Fixed pattern matching HighCustomHotCatalogView.tsx footer actions
      function SafeHighCustomFooterActions({
        loadingMore,
        loadError,
        hasMore,
        shownCount,
        totalCount,
      }: {
        loadingMore: boolean
        loadError: string | null
        hasMore: boolean
        shownCount: number
        totalCount: number
      }) {
        return React.createElement(
          'div',
          { className: 'hc-footer-actions' },
          React.createElement(
            'p',
            { className: 'hc-count-note' },
            React.createElement(
              'span',
              { key: `${shownCount}-${totalCount}` },
              `Showing ${shownCount} of ${totalCount} custom pieces`
            )
          ),
          loadError
            ? React.createElement(
                'button',
                { key: 'retry', type: 'button', className: 'hc-cta' },
                React.createElement('span', null, 'Retry loading more')
              )
            : hasMore
              ? React.createElement(
                  'button',
                  {
                    key: 'load-more',
                    type: 'button',
                    className: 'hc-cta',
                    disabled: loadingMore,
                  },
                  loadingMore
                    ? React.createElement(
                        'span',
                        { key: 'loading', className: 'inline-flex items-center gap-[10px]' },
                        React.createElement('svg', { 'aria-hidden': 'true' }),
                        React.createElement('span', null, 'Loading more…')
                      )
                    : React.createElement('span', { key: 'idle' }, 'Load more designs')
                )
              : React.createElement(
                  'a',
                  { key: 'explore-shop', href: '/shop', className: 'hc-cta' },
                  React.createElement('span', null, 'Explore the shop'),
                  React.createElement('svg', { 'aria-hidden': 'true' })
                )
        )
      }

      const safeHost = doc.createElement('div')
      container.appendChild(safeHost)
      const safeRoot = createRoot(safeHost as unknown as HTMLElement)

      // Initial idle -> translate -> loadingMore=true -> translate -> loadingMore=false (page 2 loaded)
      // -> loadError -> retry -> hasMore=false (Explore the shop)
      const states = [
        { loadingMore: false, loadError: null, hasMore: true, shownCount: 24, totalCount: 96 },
        { loadingMore: true, loadError: null, hasMore: true, shownCount: 24, totalCount: 96 },
        { loadingMore: false, loadError: null, hasMore: true, shownCount: 48, totalCount: 96 },
        { loadingMore: false, loadError: 'HTTP 502', hasMore: true, shownCount: 48, totalCount: 96 },
        { loadingMore: true, loadError: null, hasMore: true, shownCount: 48, totalCount: 96 },
        { loadingMore: false, loadError: null, hasMore: false, shownCount: 96, totalCount: 96 },
      ]

      for (const state of states) {
        await act(async () => {
          safeRoot.render(React.createElement(SafeHighCustomFooterActions, state))
        })
        simulateGoogleTranslateWrap(safeHost, doc)
      }

      assert.match(safeHost.textContent, /Showing 96 of 96 custom pieces/)
      assert.match(safeHost.textContent, /Explore the shop/)

      await act(async () => {
        safeRoot.unmount()
      })
    })
  })

  it('reproduces the legacy StatementVideo insertBefore crash and proves <span>-wrapped Official update survives previewPaused toggles under Google Translate', async () => {
    await withFakeDom(async ({ doc, container, createRoot }) => {
      // 1. Legacy pattern: conditional <Play /> inserted before bare text "Official update"
      function LegacyWatchButton({ previewPaused }: { previewPaused: boolean }) {
        return React.createElement(
          'button',
          { type: 'button' },
          React.createElement('svg', { 'data-icon': 'volume-x' }),
          previewPaused ? React.createElement('svg', { 'data-icon': 'play' }) : null,
          'Official update'
        )
      }

      const legacyHost = doc.createElement('div')
      container.appendChild(legacyHost)
      const legacyRoot = createRoot(legacyHost as unknown as HTMLElement)

      await act(async () => {
        legacyRoot.render(React.createElement(LegacyWatchButton, { previewPaused: false }))
      })
      simulateGoogleTranslateWrap(legacyHost, doc)

      let legacyErr: unknown = null
      try {
        await act(async () => {
          legacyRoot.render(React.createElement(LegacyWatchButton, { previewPaused: true }))
        })
      } catch (err) {
        legacyErr = err
      }
      assert.ok(
        legacyErr instanceof DOMException && legacyErr.name === 'NotFoundError',
        `Expected legacy StatementVideo button to throw NotFoundError on insertBefore, got: ${String(legacyErr)}`
      )

      // 2. Fixed pattern matching StatementVideo.tsx
      function SafeWatchButton({ previewPaused }: { previewPaused: boolean }) {
        return React.createElement(
          'button',
          { type: 'button' },
          React.createElement('svg', { 'data-icon': 'volume-x' }),
          previewPaused ? React.createElement('svg', { 'data-icon': 'play' }) : null,
          React.createElement('span', null, 'Official update')
        )
      }

      const safeHost = doc.createElement('div')
      container.appendChild(safeHost)
      const safeRoot = createRoot(safeHost as unknown as HTMLElement)

      for (const paused of [false, true, false, true]) {
        await act(async () => {
          safeRoot.render(React.createElement(SafeWatchButton, { previewPaused: paused }))
        })
        simulateGoogleTranslateWrap(safeHost, doc)
      }

      assert.match(safeHost.textContent, /Official update/)

      await act(async () => {
        safeRoot.unmount()
      })
    })
  })

  it('enforces <span> wrapping and zero backdrop-blur in HighCustomHotCatalogView.tsx and StatementVideo.tsx', () => {
    const highCustomSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HighCustomHotCatalogView.tsx'),
      'utf8'
    )
    const statementVideoSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/StatementVideo.tsx'),
      'utf8'
    )

    // HighCustomHotCatalogView: load-more button branches & dynamic count wrapped in keyed <span>
    assert.match(highCustomSrc, /data-testid="high-custom-load-more"/)
    assert.match(highCustomSrc, /<span\s+key="loading"[\s\S]*<span>Loading more…<\/span>\s*<\/span>/)
    assert.match(highCustomSrc, /<span key="idle">Load more designs<\/span>/)
    assert.match(highCustomSrc, /<span key=\{\`\$\{products\.length\}-\$\{totalCount\}\`\}>/)
    assert.match(highCustomSrc, /<span>Retry loading more<\/span>/)
    assert.match(highCustomSrc, /<span>Show all custom pieces<\/span>/)
    assert.match(highCustomSrc, /<span>Explore the shop<\/span>/)
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(highCustomSrc),
      false,
      'HighCustomHotCatalogView.tsx must not use backdrop-blur or backdrop-filter'
    )

    // StatementVideo: Official update & livestream labels wrapped in <span>
    assert.match(
      statementVideoSrc,
      /\{previewPaused && <Play[\s\S]*?\/>\s*\}\s*<span>Official update<\/span>/
    )
    assert.match(statementVideoSrc, /<Play size=\{13\} aria-hidden \/>\s*<span>Official update<\/span>/)
    assert.match(statementVideoSrc, /<span>\{link\.label\}<\/span>/)
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(statementVideoSrc),
      false,
      'StatementVideo.tsx must not use backdrop-blur or backdrop-filter'
    )
  })
})
