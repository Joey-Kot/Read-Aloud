import { it, describe, expect, vi } from 'vitest'
import { loadRule, matches } from '../../src/reading/rules'
import { segments, segmentationDefaults } from '../../src/reading/segments'
import { Playback } from '../../src/reading/playback'
import { networkDefaults } from '../../src/infra/network'

describe('page matching', () => {
  it('preserves selector lists and defaults older rules to no exclusions', () => {
    const metadata = { id: 'one', enabled: false, pattern: 'example.com' }
    const selectors = ['h1, h2', 'main :is(p, q)']
    const rule = { ...metadata, selectors, excludeSelectors: [] }
    expect(loadRule({ ...metadata, title: 'h1, h2', body: 'main :is(p, q)' })).toEqual(rule)
    expect(loadRule({ ...metadata, selectors })).toEqual(rule)
    expect(loadRule({ ...metadata, title: '', body: 'article' }).selectors).toEqual(['article'])
    const saved = { ...rule, excludeSelectors: ['aside, .ad', '[data-label="a,b"]'] }
    expect(loadRule(saved)).toEqual(saved)
  })
  const url = new URL('https://Docs.Example.com:123/docs/JS?q=1#top')
  it.each([
    '',
    '*',
    '*.example.com',
    'DOCS.example.com:123/docs/*',
    'docs.example.com/docs/JS?q=1#top',
    'https://*.example.com:123/*',
  ])('matches %s', (pattern) => {
    expect(matches(pattern, url)).toBe(true)
  })
  it.each([
    'example.com',
    'docs.example.com:12',
    'docs.example.com/docs/js*',
    '*Xexample.com',
    'http://docs.example.com*',
  ])('does not match %s', (pattern) => {
    expect(matches(pattern, url)).toBe(false)
  })
  it('supports literal special characters and top-level wildcard domains', () => {
    expect(matches('*.example.com', new URL('https://example.com'))).toBe(true)
    expect(matches('*.example.com', new URL('https://example.com.evil.org'))).toBe(false)
    expect(matches('a*a', new URL('https://a'))).toBe(false)
  })
})
describe('segmentation', () => {
  const split = (text: string, max_chars: number) =>
    segments([text], { ...segmentationDefaults, max_chars })
  it('merges consecutive paragraphs shorter than 100 characters by default', () => {
    const short = '字'.repeat(99)
    const full = '字'.repeat(100)
    expect(segments([' A ', '', short, full, 'B'], segmentationDefaults)).toEqual([
      'A\n' + short,
      full,
      'B',
    ])
  })
  it('preserves individual paragraphs when merging is disabled', () => {
    const config = { ...segmentationDefaults, merge_enabled: false }
    expect(segments([' A ', '', 'B', 'C'], config)).toEqual(['A', 'B', 'C'])
  })
  it('limits segments to 300 characters by default', () => {
    const full = '字'.repeat(300)
    expect(segments([full + '末'], segmentationDefaults)).toEqual([full, '末'])
  })
  it('prefers sentence boundaries, then pauses, then words or code points', () => {
    expect(split('“你好！”再见，你好世界。', 8)).toEqual(['“你好！”', '再见，你好世界。'])
    expect(split('你好，abcdef', 5)).toEqual(['你好，', 'abcde', 'f'])
    expect(split('One. Two here.', 7)).toEqual(['One.', 'Two', 'here.'])
    expect(split('123.45', 5)).toEqual(['123.4', '5'])
    expect(split('甲😀乙😀丙', 2)).toEqual(['甲😀', '乙😀', '丙'])
  })
  it('merges runs of consecutive short paragraphs up to both limits', () => {
    const s = { ...segmentationDefaults, merge_enabled: true, short_chars: 4, max_chars: 10 }
    const paras = ['ab', 'cd', 'ef', 'gh', 'long', 'i']
    expect(segments(paras, s)).toEqual(['ab\ncd\nef', 'gh', 'long', 'i'])
    expect(segments(paras, s, (v) => v.length <= 5)).toEqual(['ab\ncd', 'ef\ngh', 'long', 'i'])
  })
  it('applies the provider limit even when local splitting is off', () => {
    const text = '你a😀'.repeat(2400)
    const pieces = segments(
      [text],
      { ...segmentationDefaults, max_enabled: false },
      (s) => Buffer.byteLength(s) < 903,
    )
    expect(pieces.every((s) => Buffer.byteLength(s) < 903)).toBe(true)
    expect(pieces.join('')).toEqual(text)
    expect(() => segments(['x'], segmentationDefaults, () => false)).toThrow()
  })
})

function reading(ahead = networkDefaults.prefetch, parallel = networkDefaults.concurrency) {
  const requests: {
    i: number
    signal: AbortSignal
    resolve: (n: number) => void
    reject: (e: Error) => void
  }[] = []
  const players: {
    i: number
    end: () => void
    pause: () => void
    dispose: () => void
    play: () => Promise<void>
  }[] = []
  const display = vi.fn()
  const reader = new Playback<number>(10, ahead, parallel, {
    request(i, signal) {
      return new Promise<number>((resolve, reject) => requests.push({ i, signal, resolve, reject }))
    },
    create(i, end) {
      const player = { i, end, play: vi.fn(async () => {}), pause: vi.fn(), dispose: vi.fn() }
      players.push(player)
      return player
    },
    display,
  })
  async function complete(k: number) {
    requests[k].resolve(requests[k].i)
    await Promise.resolve()
    await Promise.resolve()
  }
  reader.seek(0)
  return { reader, players, requests, complete, display, indices: () => requests.map((r) => r.i) }
}
describe('playback-driven prefetch', () => {
  it('never advances the default window when synthesis finishes', async () => {
    const { reader, players, indices, complete } = reading()
    expect(indices()).toEqual([0])
    await complete(0)
    await complete(1)
    expect(indices()).toEqual([0, 1])
    expect(reader.index).toBe(0)
    players[0].end()
    expect(indices()).toEqual([0, 1, 2])
    expect(players[1].i).toBe(1)
    expect(players[0].dispose).toHaveBeenCalledOnce()
  })
  it('caps parallel dispatch and reuses out-of-order results', async () => {
    const { reader, players, requests, indices, complete } = reading(3, 2)
    expect(indices()).toEqual([0, 1])
    await complete(1)
    await complete(2)
    expect(indices()).toEqual([0, 1, 2, 3])
    expect(players).toHaveLength(0)
    reader.seek(2)
    expect(requests[0].signal.aborted).toBe(true)
    expect(players[0].i).toBe(2)
    await complete(0)
    expect(indices()).toEqual([0, 1, 2, 3, 4])
    expect(players).toHaveLength(1)
  })
  it('cancels a stale request, ignoring its late result and callbacks', async () => {
    const { reader, players, requests, indices, complete } = reading()
    await complete(0)
    reader.seek(6)
    expect(requests[1].signal.aborted).toBe(true)
    await complete(1)
    await complete(2)
    players[0].end()
    expect(reader.index).toBe(6)
    expect(indices()).toEqual([0, 1, 6, 7])
    reader.stop()
    await complete(3)
    expect(requests[3].signal.aborted).toBe(true)
    expect(reader.status).toBe('stopped')
    expect(players.map((p) => p.i)).toEqual([0, 6])
  })
  it('pauses before audio arrives and resumes the same source', async () => {
    const { reader, players, indices, complete } = reading()
    reader.toggle()
    await complete(0)
    expect(indices()).toEqual([0])
    expect(players).toHaveLength(0)
    reader.toggle()
    reader.toggle()
    expect(players[0].pause).toHaveBeenCalledOnce()
    reader.toggle()
    expect(players[0].play).toHaveBeenCalledTimes(2)
    expect(indices()).toEqual([0, 1])
  })
  it('supports zero prefetch, end and replay', async () => {
    const { reader, players, indices, complete } = reading(0, 4)
    await complete(0)
    reader.seek(9)
    await complete(1)
    players[1].end()
    expect(reader.status).toBe('ended')
    reader.toggle()
    expect(indices()).toEqual([0, 9, 0])
  })
  it('surfaces speculative failures only if playback reaches them', async () => {
    const { reader, players, requests, indices, complete } = reading()
    await complete(0)
    requests[1].reject(new Error('network'))
    await Promise.resolve()
    expect(reader.status).toBe('playing')
    players[0].end()
    expect(reader.status).toBe('error')
    reader.toggle()
    expect(indices()).toEqual([0, 1, 1])
  })
})
