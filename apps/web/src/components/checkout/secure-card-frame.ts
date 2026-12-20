// Some emulated high-density screens lay out cross-site frames in a smaller
// viewport. Measure a blank sandbox without reading the provider's document.
export function fitSecureCardFrame(frame: HTMLIFrameElement) {
  const host = frame.parentElement!
  const root = document.documentElement
  const previousOverflow = root.style.overflowX
  const space = document.createElement('div')
  space.setAttribute('aria-hidden', 'true')
  let scale = 1
  let releaseProbe: (() => void) | undefined
  let timer: number | undefined
  let animation = 0

  const reset = () => {
    space.remove()
    if (root.style.overflowX === 'clip') root.style.overflowX = previousOverflow
    host.style.removeProperty('height')
    host.style.removeProperty('clip-path')
    frame.style.removeProperty('height')
    frame.style.removeProperty('width')
    frame.style.removeProperty('max-width')
  }
  const fit = () => {
    if (scale === 1) return
    // The provider can resize its form after validation. Keep the surrounding
    // row at that height and clip the extra iframe area away from other controls.
    const height = Number.parseFloat(frame.height) || 131
    root.style.overflowX = 'clip'
    host.style.clipPath = 'inset(0)'
    host.style.height = height + 'px'
    frame.style.maxWidth = 'none'
    frame.style.width = scale * 100 + '%'
    frame.style.height = Math.ceil(height * scale) + 'px'
  }
  // Affected browsers also offset touch coordinates by the frame's distance
  // from the top. Align it when the buyer opens or focuses the card fields.
  const align = () => {
    if (scale === 1 || !host.isConnected) return
    const top = host.getBoundingClientRect().top
    if (Math.abs(top) < 2) return
    const extra = Math.ceil(top + window.scrollY + root.clientHeight - root.scrollHeight)
    if (extra > 0) {
      space.style.flex = 'none'
      space.style.height = space.offsetHeight + extra + 'px'
      document.body.appendChild(space)
    }
    host.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' })
  }
  const focus = () => {
    cancelAnimationFrame(animation)
    animation = requestAnimationFrame(() => {
      if (document.activeElement === frame) align()
    })
  }
  const measure = () => {
    releaseProbe?.()
    const probe = document.createElement('iframe')
    probe.sandbox.add('allow-scripts')
    probe.tabIndex = -1
    probe.setAttribute('aria-hidden', 'true')
    probe.title = 'Layout measurement'
    probe.style.cssText = 'position:fixed;left:-700px;top:0;visibility:hidden;pointer-events:none;width:600px;height:300px;max-width:none;border:0'
    const receive = (event: MessageEvent) => {
      if (event.source !== probe.contentWindow || event.origin !== 'null' ||
          event.data?.type !== 'card-frame-size') return
      const { w, h } = event.data
      if (!Number.isInteger(w) || !Number.isInteger(h) || w < 100 || h < 50) return
      const ratio = probe.clientWidth / w
      if (Math.abs(probe.clientHeight / ratio - h) <= 1) {
        const entering = scale === 1 && ratio > 1.01
        if (scale !== 1 && ratio <= 1.01) reset()
        scale = ratio > 1.01 ? ratio : 1
        fit()
        const rect = host.getBoundingClientRect()
        if (document.activeElement === frame || (entering && rect.top >= 0 && rect.bottom <= root.clientHeight)) align()
      }
      releaseProbe?.()
    }
    const timeout = window.setTimeout(() => releaseProbe?.(), 2000)
    releaseProbe = () => {
      window.clearTimeout(timeout)
      window.removeEventListener('message', receive)
      probe.remove()
      releaseProbe = undefined
    }
    window.addEventListener('message', receive)
    // Wait for the isolated renderer to adopt the current display scale.
    probe.srcdoc = '<!doctype html><script>setTimeout(()=>parent.postMessage({type:"card-frame-size",w:innerWidth,h:innerHeight},"*"),150)</script>'
    document.body.appendChild(probe)
  }
  const resize = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(measure, 150)
  }
  const observer = new MutationObserver(fit)
  observer.observe(frame, { attributes: true, attributeFilter: ['height'] })
  window.addEventListener('resize', resize)
  window.addEventListener('blur', focus)
  measure()
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', resize)
    window.removeEventListener('blur', focus)
    window.clearTimeout(timer)
    cancelAnimationFrame(animation)
    releaseProbe?.()
    if (scale !== 1) reset()
  }
}
