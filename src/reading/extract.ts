// Serialized by chrome.scripting.executeScript. Keep this function self-contained.
// It runs once in the isolated world, with no access to engine configuration.
export function extract(rules: { include: string; exclude: string }[], expectedUrl: string) {
  if (location.href !== expectedUrl || !document.body) return null
  const ignored = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'INPUT',
    'TEXTAREA',
    'SELECT',
    'IFRAME',
    'CANVAS',
    'OBJECT',
    'AUDIO',
    'VIDEO',
  ])
  const blocks = /^(block|flow-root|flex|grid|list-item|table|table-row|table-cell|table-caption)$/
  const styles = new WeakMap<Element, CSSStyleDeclaration>()
  const style = (el: Element) => {
    let css = styles.get(el)
    if (!css) {
      css = getComputedStyle(el)
      styles.set(el, css)
    }
    return css
  }
  function collect(roots: Set<Element>, excluded: Set<Element>) {
    const lines: string[] = []
    let line = ''
    function flush() {
      const text = line.replace(/[\s\u00a0]+/gu, ' ').trim()
      if (text) lines.push(text)
      line = ''
    }
    // A single walk keeps nested and overlapping matches in DOM order.
    function visit(node: Node, selected: boolean, visible: boolean, pre: boolean) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!selected || !visible) return
        const text = node.nodeValue ?? ''
        if (!pre) line += text.replace(/\s+/gu, ' ')
        else {
          const parts = text.split(/\r?\n/)
          line += parts[0]
          for (let i = 1; i < parts.length; i++) {
            flush()
            line += parts[i]
          }
        }
        return
      }
      if (
        !(node instanceof Element) ||
        ignored.has(node.tagName) ||
        node.getAttribute('aria-hidden') === 'true'
      )
        return
      const css = style(node)
      if (
        css.display === 'none' ||
        css.contentVisibility === 'hidden' ||
        css.opacity === '0' ||
        css.clipPath === 'inset(50%)' ||
        css.clip === 'rect(0px, 0px, 0px, 0px)' ||
        (css.overflowY === 'hidden' && css.height === '0px') ||
        (css.overflowX === 'hidden' && css.width === '0px')
      )
        return
      const root = roots.has(node)
      const reading = selected || root
      const shown = css.visibility === 'visible' && css.fontSize !== '0px'
      // A wildcard also matches inline descendants. Keep these in the
      // surrounding sentence when an ancestor already selected the text.
      const boundary = reading && (!selected || blocks.test(css.display) || node.tagName === 'BR')
      if (boundary) flush()
      // Keep block boundaries, but never visit a nested match inside an excluded subtree.
      if (excluded.has(node)) return
      if (node instanceof HTMLDetailsElement && !node.open) {
        const summary = node.querySelector(':scope > summary')
        if (summary) visit(summary, reading, shown, false)
      } else {
        const preserve = /^(pre|break-spaces)/.test(css.whiteSpace)
        const slot = node instanceof HTMLSlotElement ? node.assignedNodes({ flatten: true }) : []
        const children = slot.length ? slot : (node.shadowRoot ?? node).childNodes
        for (const child of children) visit(child, reading, shown, preserve)
      }
      if (boundary) flush()
    }
    visit(document.documentElement, false, true, false)
    flush()
    return lines
  }
  const result = (paragraphs: string[]) => ({
    paragraphs,
    lang: document.documentElement.lang,
    title: document.title,
  })
  // querySelectorAll does not cross shadow boundaries. Search each open
  // tree independently, then read the composed tree once in display order.
  const scopes: (Document | ShadowRoot)[] = [document]
  if (rules.length)
    for (const scope of scopes) {
      for (const el of scope.querySelectorAll('*')) if (el.shadowRoot) scopes.push(el.shadowRoot)
    }
  function select(selectors: string) {
    const elements = new Set<Element>()
    if (selectors)
      for (const scope of scopes) for (const el of scope.querySelectorAll(selectors)) elements.add(el)
    return elements
  }
  const fallbackExcluded = new Set<Element>()
  for (const { include, exclude } of rules) {
    try {
      const roots = select(include)
      const excluded = select(exclude)
      if (roots.size) {
        const lines = collect(roots, excluded)
        if (lines.length) return result(lines)
      }
      // Later rules are independent, but full-page fallback must not restore excluded text.
      for (const el of excluded) fallbackExcluded.add(el)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'SyntaxError')) throw e
    }
  }
  return result(collect(new Set([document.body]), fallbackExcluded))
}
