export interface Rule {
  id: string
  enabled: boolean
  pattern: string
  // Each entry is a CSS selector list. Let the browser parse commas inside
  // pseudo-classes, escaped identifiers and quoted attribute values.
  selectors: string[]
}

type LegacyRule = Omit<Rule, 'selectors'> & { title: string; body: string }

export function loadRule(rule: Rule | LegacyRule): Rule {
  if ('selectors' in rule) return rule
  const { title, body, ...rest } = rule
  return { ...rest, selectors: [title, body].filter(Boolean) }
}

// Only * is special. Match literal chunks instead of compiling user input
// to a backtracking regular expression.
function glob(pattern: string, value: string) {
  const parts = pattern.split('*')
  if (parts.length === 1) return value === pattern
  const start = parts.shift()!
  const end = parts.pop()!
  if (!value.startsWith(start) || !value.endsWith(end)) return false
  let cursor = start.length
  for (const part of parts) {
    const found = value.indexOf(part, cursor)
    if (found < 0) return false
    cursor = found + part.length
  }
  return cursor <= value.length - end.length
}

export function matches(pattern: string, url: URL) {
  const target = pattern.trim() || '*'
  if (target.includes('://')) return glob(target, url.href)
  const slash = target.indexOf('/')
  const host = (slash === -1 ? target : target.slice(0, slash)).toLowerCase()
  const domain = host.includes(':') ? url.host : url.hostname
  return (
    (glob(host, domain) || host === '*.' + domain) &&
    (slash === -1 || glob(target.slice(slash), url.pathname + url.search + url.hash))
  )
}
