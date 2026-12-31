import { assert } from '../infra/common'

export const segmentationDefaults = {
  max_enabled: true,
  max_chars: 300,
  merge_enabled: true,
  short_chars: 100,
}
export type Segmentation = typeof segmentationDefaults

// Match Studio's priorities: end punctuation (including closing quotes),
// then a pause, then a Unicode code point. Never split a surrogate pair.
function boundary(candidate: string, next: string) {
  let end = 0
  const marked = candidate + next
  for (const m of marked.matchAll(/[。！？!?…][”’」』）》）"']*|\.[”’」』）》）"']*(?=\s|$)/gu)) {
    const stop = m.index + m[0].length
    if (stop <= candidate.length) end = stop
  }
  if (end) return end
  for (const m of candidate.matchAll(/[，,、；;：:]/gu)) end = m.index + 1
  if (end) return end
  // English prose can have a long run without punctuation.
  const space = candidate.lastIndexOf(' ')
  return space > 0 ? space + 1 : candidate.length
}

export function segments(
  paragraphs: string[],
  config: Segmentation,
  fits: (text: string) => boolean = () => true,
) {
  const max = config.max_enabled ? config.max_chars : Infinity
  const result: string[] = []
  let previousShort = false
  function add(value: string) {
    if (!value) return
    const short = config.merge_enabled && Array.from(value).length < config.short_chars
    if (short && previousShort) {
      const combined = result[result.length - 1] + '\n' + value
      if (Array.from(combined).length <= max && fits(combined)) {
        result[result.length - 1] = combined
        return
      }
    }
    result.push(value)
    previousShort = short
  }
  for (const raw of paragraphs) {
    const chars = Array.from(raw.trim())
    for (let at = 0; at < chars.length;) {
      const cap = Math.min(max, chars.length - at)
      let low = 0,
        high = Math.min(256, cap)
      const piece = (n: number) => chars.slice(at, at + n).join('')
      while (high < cap && fits(piece(high))) {
        low = high
        high = Math.min(high * 2, cap)
      }
      if (fits(piece(high))) low = high
      else
        while (high - low > 1) {
          const mid = Math.floor((low + high) / 2)
          if (fits(piece(mid))) low = mid
          else high = mid
        }
      assert(low > 0, '引擎的输入上限过小')
      let value = piece(low)
      if (at + low < chars.length) value = value.slice(0, boundary(value, chars[at + low]))
      at += Array.from(value).length
      add(value.trim())
      while (at < chars.length && /\s/u.test(chars[at])) at++
    }
  }
  return result
}
