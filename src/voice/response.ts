import { assert, plain, Problem } from '../infra/common'
import { bodyText, eventRecords } from '../infra/http'
import { Chunks, decode, maxBytes } from './audio'
import { equal } from './provider'
import type { Captures, Match, Output, ResponseSpec, Values } from './types'

function pointer(value: unknown, path: string): unknown {
  if (!path) return value
  for (const raw of path.slice(1).split('/')) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    if (value == null || typeof value !== 'object' || !Object.hasOwn(value, key)) return
    value = (value as Values)[key]
  }
  return value
}
export const agrees = (rule: Match | undefined, value: unknown) =>
  !!rule && equal(pointer(value, rule.pointer), rule.equals)

export function check(out: Output, value: unknown, strict = true) {
  if (
    agrees(out.error, value) ||
    (out.success &&
      (strict || pointer(value, out.success.pointer) !== undefined) &&
      !agrees(out.success, value))
  )
    throw new Problem('语音服务返回错误，请核对参数与凭据', '语音 API')
}
export function capture(target: Values, fields: Captures = {}, value: unknown, headers: Headers) {
  for (const [key, item] of Object.entries(fields)) {
    const v = 'header' in item ? headers.get(item.header) : pointer(value, item.pointer)
    assert(v != null && v !== '', '缺少前一阶段的输出')
    target[key] = v
  }
}

const json = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    throw new Problem('响应不是有效的 JSON', '语音 API')
  }
}
export async function readJSON(r: Response, stage?: Output) {
  if (
    stage &&
    !stage.success &&
    !stage.error &&
    !Object.values(stage.captures ?? {}).some((c) => 'pointer' in c)
  ) {
    void r.body?.cancel().catch(() => {})
    return null
  }
  const value = await bodyText(r, maxBytes * 2)
  return value.trim() ? json(value) : null
}
// Continuous JSON objects may be adjacent, without a line delimiter.
// Track string escapes to avoid treating braces in values as delimiters.
export function* objects(source: string) {
  let depth = 0,
    start = 0,
    quoted = false,
    escape = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (!depth) {
      if (/\s/.test(c)) continue
      assert(c === '{', '响应不是有效的 JSON')
      start = i
    }
    if (escape) escape = false
    else if (quoted && c === '\\') escape = true
    else if (c === '"') quoted = !quoted
    else if (!quoted) {
      if (c === '{') depth++
      else if (c === '}' && --depth === 0) yield json(source.slice(start, i + 1))
    }
  }
  assert(depth === 0, '未收到完整的语音响应')
}

export class Track {
  private chunks = new Chunks()
  private summary?: Uint8Array
  private address = ''
  private finalAddress = ''
  private mime = ''
  private hasBytes = false
  private complete = false

  constructor(private spec: ResponseSpec) {}
  add(bytes: Uint8Array) {
    this.chunks.add(bytes)
    this.hasBytes = true
  }
  push(value: unknown, strict = false) {
    const { audio, summary, complete } = this.spec
    check(this.spec, value, strict)
    if (audio.decode !== 'raw') {
      const data = pointer(value, audio.pointer!)
      if (data != null && data !== '') {
        assert(typeof data === 'string', '无效的音频数据')
        if (audio.mime_pointer) {
          const mime = pointer(value, audio.mime_pointer)
          assert(typeof mime === 'string' && /^audio\//i.test(mime), '无效的音频数据')
          this.mime = mime
        }
        const final = agrees(summary, value)
        if (audio.decode === 'url' || audio.decode === 'zip_url') {
          if (final) this.finalAddress = data
          else this.address = data
        } else {
          const part = decode(data, audio.decode === 'hex')
          if (final) this.summary = part
          else this.add(part)
        }
      }
    }
    this.complete = agrees(complete, value)
    return this.complete
  }
  async stream(r: Response, transport: string) {
    if (transport === 'json_stream') {
      for (const value of objects(await bodyText(r, maxBytes * 2))) if (this.push(value)) break
    } else {
      for await (const { event, data } of eventRecords(r, transport === 'sse', maxBytes * 2)) {
        if (event === 'error') throw new Problem('语音服务返回错误，请核对参数与凭据')
        if (data.trim() === '[DONE]') break
        const value = data ? json(data) : {}
        if (event && plain(value)) value._event = event
        if (this.push(value)) break
      }
    }
  }
  async finish(download: (address: string) => Promise<Uint8Array>) {
    assert(!this.spec.complete || this.complete, '未收到完整的语音响应')
    const url = (this.spec.use_summary && this.finalAddress) || this.address || this.finalAddress
    const bytes = url
      ? await download(url)
      : this.summary && (this.spec.use_summary || !this.hasBytes)
        ? this.summary
        : this.chunks.bytes()
    return { bytes, mime: this.mime }
  }
}
