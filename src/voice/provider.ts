import { assert, limitTree, plain, safeName, urlOf } from '../infra/common'
import type {
  Auth,
  Basic,
  Engine,
  Option,
  Provider,
  RequestSpec,
  Values,
  Match,
  Captures,
} from './types'

export const input = { $input: 'segment_text' }
export function compatible(name: string, config: Basic, authenticated: boolean): Provider {
  const url = urlOf(config.base_url)
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (!url.pathname.endsWith('/audio/speech'))
    url.pathname = url.pathname.replace(/\/+$/, '') + '/audio/speech'
  assert(name.trim() && config.model.trim() && config.voice.trim(), '请填写名称、模型和音色')
  assert(
    config.speed === undefined || (config.speed >= 0.25 && config.speed <= 4),
    '语速范围为 0.25 至 4',
  )
  const { model, voice, speed, instructions, response_format } = config
  const value: Values = { model, input, voice }
  if (speed != null) value.speed = speed
  if (instructions) value.instructions = instructions
  if (response_format) value.response_format = response_format
  return {
    schema_version: 1,
    name,
    transport: 'http',
    auth: authenticated ? { kind: 'bearer', credential_ref: 'api_key' } : { kind: 'none' },
    input_limit: { unit: 'character', max_exclusive: 4097 },
    request: { method: 'POST', url: url.href, body: { kind: 'json', value } },
    response: { audio: { decode: 'raw', ...(response_format ? { format: response_format } : {}) } },
  }
}

export function activeOption(option: Option, values: Values) {
  return !option.when || equal(values[option.when.option], option.when.equals)
}
// chrome.storage may return object keys in a different order.
export function stable(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    plain(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  )
}
export const equal = (a: unknown, b: unknown) => stable(a) === stable(b)

function checkValue(option: Option, v: unknown) {
  const allowed = (choice: unknown) => option.choices?.some((c) => equal(c, choice))
  const type = option.type
  const valid =
    type === 'text'
      ? typeof v === 'string'
      : type === 'boolean'
        ? typeof v === 'boolean'
        : type === 'select'
          ? allowed(v)
          : type === 'multi_select'
            ? Array.isArray(v) && v.every(allowed)
            : type === 'object'
              ? plain(v)
              : type === 'array'
                ? Array.isArray(v)
                : typeof v === 'number' &&
                  Number.isFinite(v) &&
                  (type === 'number' || Number.isSafeInteger(v)) &&
                  v >= (option.min ?? -Infinity) &&
                  v <= (option.max ?? Infinity)
  assert(valid, option.label + ' 数值或范围无效')
}
export function parameters(p: Provider, provided: Values) {
  const entries = Object.entries(p.options ?? {})
  const values = Object.fromEntries(entries.map(([key, o]) => [key, provided[key] ?? o.default]))
  for (const [key, option] of entries) {
    const v = values[key]
    if (!activeOption(option, values)) {
      delete values[key]
      continue
    }
    if (v == null || v === '' || (option.type === 'multi_select' && Array.isArray(v) && !v.length)) {
      assert(!option.required, option.label + ' 为必填项')
      delete values[key]
    } else checkValue(option, v)
  }
  limitTree(values)
  return values
}

export function requests(p: Provider) {
  return [
    ...(p.prepare ?? []).map((s) => s.request),
    p.request,
    ...(p.poll
      ? [
          p.poll.request,
          ...(p.poll.prepare_result ?? []).map((s) => s.request),
          ...(p.poll.result_request ? [p.poll.result_request] : []),
        ]
      : []),
  ]
}
export function authFor(p: Provider, r: RequestSpec): Auth {
  return r.auth ?? p.auth ?? { kind: 'none' }
}
export function refs(auth: Auth): string[] {
  if (auth.kind === 'none') return []
  const keys = [auth.credential_ref]
  if (auth.kind === 'sig_v4') keys.push(auth.access_key_ref)
  if (auth.kind === 'tc3') keys.push(auth.secret_id_ref)
  if (auth.kind === 'xfyun') keys.push(auth.api_key_ref)
  if ('token_ref' in auth && auth.token_ref) keys.push(auth.token_ref)
  return keys
}
export const aliases = (p: Provider) => [...new Set(requests(p).flatMap((r) => refs(authFor(p, r))))]

export function resolved(r: RequestSpec, values: Values) {
  const url = new URL(r.url)
  if (r.subdomain) {
    const label = values[r.subdomain.$option]
    assert(
      typeof label === 'string' && /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label),
      '子域名必须是单个 DNS 名称段',
    )
    const host = label.toLowerCase() + '.' + url.hostname
    url.hostname = host
    assert(url.hostname === host && host.length <= 253, '子域名必须是单个 DNS 名称段')
  }
  return url
}
export const googleToken = 'https://oauth2.googleapis.com/token'
export function targets(p: Provider, values: Values) {
  return [
    ...new Set(
      requests(p).flatMap((r) => {
        const a = authFor(p, r)
        const extra =
          a.kind === 'oauth_client'
            ? [a.token_url]
            : a.kind === 'google_service_account'
              ? [googleToken]
              : []
        return [resolved(r, values).href, ...extra]
      }),
    ),
  ]
}
export function voiceBinding(row: Engine) {
  const p = row.provider
  return stable(requests(p).map((r) => [resolved(r, row.values).href, r.path, authFor(p, r)]))
}

function validateHeader(name: string) {
  assert(
    typeof name === 'string' &&
      /^[a-zA-Z0-9_-]+$/.test(name) &&
      !/^(?:(?:sec-|proxy-)|(?:connection|content-length|cookie|host|origin|referer|set-cookie|upgrade|transfer-encoding|accept-encoding)$)/i.test(
        name,
      ),
    '无效的请求头名称',
  )
}
const validPointer = (s: unknown) =>
  typeof s === 'string' && (s === '' || (s.startsWith('/') && !/~(?![01])/.test(s)))
function match(m: Match) {
  assert(plain(m) && validPointer(m.pointer) && Object.hasOwn(m, 'equals'), '无效的 JSON 指针或条件')
}

export function parseProvider(data: unknown): Provider {
  assert(plain(data), 'Provider JSON 结构无效')
  limitTree(data)
  const p = data as Provider
  assert(
    p.schema_version === 1 && typeof p.name === 'string' && p.name.trim() && p.name.length <= 100,
    'Provider JSON 结构无效',
  )
  assert(
    ['http', 'sse', 'json_lines', 'json_stream', 'async', 'websocket'].includes(p.transport),
    '不支持此传输方式',
  )
  assert(plain(p.request) && plain(p.response?.audio), 'Provider JSON 结构无效')
  const { input_limit: limit, concurrency, timeout_seconds: timeout = 120 } = p
  assert(
    (concurrency == null || (Number.isInteger(concurrency) && concurrency > 0)) &&
      Number.isInteger(timeout) &&
      timeout >= 5 &&
      timeout <= 1800,
    '并发数或超时无效',
  )
  if (limit)
    assert(
      ['character', 'utf8_bytes', 'minimax_chinese'].includes(limit.unit) &&
        ['segment_text', 'rendered_body'].includes(limit.measure ?? 'segment_text') &&
        Number.isInteger(limit.max_exclusive) &&
        limit.max_exclusive > 1 &&
        limit.max_exclusive <= 1000001,
      '输入限制无效',
    )
  const options = p.options ?? {}
  assert(plain(options) && Object.keys(options).length <= 64, '参数声明无效')
  for (const [key, o] of Object.entries(options)) {
    assert(
      safeName(key) &&
        plain(o) &&
        typeof o.label === 'string' &&
        o.label.trim() &&
        ['text', 'integer', 'number', 'boolean', 'select', 'multi_select', 'array', 'object'].includes(
          o.type,
        ),
      '参数声明无效',
    )
    if (o.type.endsWith('select')) assert(Array.isArray(o.choices) && o.choices.length, '参数声明无效')
    assert(
      (o.min == null || Number.isFinite(o.min)) &&
        (o.max == null || Number.isFinite(o.max)) &&
        (o.min ?? -Infinity) <= (o.max ?? Infinity),
      '参数声明无效',
    )
    if (o.default != null) checkValue(o, o.default)
    if (o.when) {
      const parent = options[o.when.option]
      assert(Object.hasOwn(options, o.when.option) && !parent.when, '参数声明无效')
      checkValue(parent, o.when.equals)
    }
  }
  const seen = new Set<string>()
  let reads = false
  function template(v: unknown) {
    if (Array.isArray(v)) return v.forEach(template)
    if (!plain(v)) return
    for (const [k, value] of Object.entries(v)) {
      if (!k.startsWith('$')) {
        template(value)
        continue
      }
      assert(Object.keys(v).length === 1, '模板引用无效')
      if (k === '$input' && value === 'segment_text') reads = true
      else if (k === '$option') assert(Object.hasOwn(options, value), '未声明参数 ' + value)
      else if (k === '$capture') assert(seen.has(value), '模板引用无效')
      else if (k === '$encode' && ['base64', 'percent'].includes(value?.as) && 'value' in value)
        template(value.value)
      else assert(k === '$task' && value === 'request_id', '模板引用无效')
    }
  }
  function capture(fields?: Captures) {
    for (const [key, source] of Object.entries(fields ?? {})) {
      assert(
        safeName(key) &&
          !seen.has(key) &&
          plain(source) &&
          ('pointer' in source ? validPointer(source.pointer) : typeof source.header === 'string'),
        '模板引用无效',
      )
      seen.add(key)
    }
  }
  const ws = p.transport === 'websocket'
  const root = urlOf(p.request.url, ws)
  function request(r: RequestSpec, socket = false) {
    assert(plain(r) && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method), '请求配置无效')
    const url = urlOf(r.url, socket)
    const a = authFor(p, r)
    assert(
      plain(a) &&
        [
          'none',
          'bearer',
          'basic',
          'header',
          'query',
          'form',
          'oauth_client',
          'google_service_account',
          'sig_v4',
          'tc3',
          'xfyun',
        ].includes(a.kind) &&
        refs(a).every((k) => typeof k === 'string' && safeName(k)),
      '认证配置无效',
    )
    // Never inherit an API key across targets, including a new subdomain option.
    if (!r.auth && a.kind !== 'none')
      assert(
        root.origin === url.origin && r.subdomain?.$option === p.request.subdomain?.$option,
        '跨域请求必须单独声明认证方式',
      )
    if (a.kind === 'oauth_client') {
      urlOf(a.token_url)
      assert(typeof a.client_id === 'string' && a.client_id, '认证配置无效')
    }
    if (a.kind === 'basic') assert(typeof a.username === 'string', '认证配置无效')
    if (a.kind === 'form' || a.kind === 'query')
      assert(typeof a.name === 'string' && a.name.trim(), '认证配置无效')
    if (a.kind === 'sig_v4' || a.kind === 'tc3')
      assert(
        !socket &&
          r.body?.kind !== 'multipart' &&
          typeof a.service === 'string' &&
          a.service &&
          (a.kind !== 'sig_v4' || (typeof a.region === 'string' && a.region)),
        '认证配置无效',
      )
    if (a.kind === 'header') validateHeader(a.name)
    if (a.kind === 'form') assert(r.body?.kind === 'form', '认证配置无效')
    if (a.kind === 'xfyun') assert(socket, '认证配置无效')
    if (r.subdomain) {
      const definition = options[r.subdomain.$option]
      assert(
        definition &&
          ['text', 'select'].includes(definition.type) &&
          !definition.when &&
          (definition.required || definition.default != null),
        '参数声明无效',
      )
      for (const value of [definition.default, ...(definition.choices ?? [])])
        if (value != null) resolved(r, { [r.subdomain.$option]: value })
    }
    assert(
      plain(r.headers ?? {}) &&
        plain(r.query ?? {}) &&
        ['json', 'repeat', 'csv'].includes(r.array_encoding ?? 'repeat'),
      '请求配置无效',
    )
    const headers = new Set<string>()
    for (const key of Object.keys(r.headers ?? {})) {
      validateHeader(key)
      const name = key.toLowerCase()
      assert(!headers.has(name), '无效的请求头名称')
      assert(
        !/^(authorization|x-api-key|api-key|xi-api-key|ocp-apim-subscription-key|x-goog-api-key|x-amz-security-token|x-tc-token)$/.test(
          name,
        ),
        '认证配置无效',
      )
      headers.add(name)
    }
    if (socket) assert(r.method === 'GET', 'WebSocket 会话配置无效')
    if (r.idempotency_header) validateHeader(r.idempotency_header)
    assert(!r.path || Array.isArray(r.path), '请求配置无效')
    const b = r.body
    if (b && b.kind !== 'empty') {
      assert(
        r.method !== 'GET' && !socket && ['json', 'text', 'ssml', 'form', 'multipart'].includes(b.kind),
        '请求配置无效',
      )
      if (b.kind === 'json' || b.kind === 'text') assert(Object.hasOwn(b, 'value'), '请求配置无效')
      if (b.kind === 'form') assert(plain(b.fields), '请求配置无效')
      if (b.kind === 'multipart') {
        assert(plain(b.fields ?? {}) && Array.isArray(b.files ?? []), '请求配置无效')
        for (const file of b.files ?? [])
          assert(
            plain(file) &&
              [file.field, file.filename, file.mime].every((f) => typeof f === 'string' && f) &&
              Object.hasOwn(file, 'value'),
            '请求配置无效',
          )
      }
      if (b.kind === 'ssml') {
        assert(typeof b.template === 'string', '请求配置无效')
        for (const m of b.template.matchAll(/\{\{([^{}]+)\}\}/g)) {
          const term = m[1]
          if (term === 'segment_text') reads = true
          else if (term.startsWith('option.')) template({ $option: term.slice(7) })
          else if (term.startsWith('capture.')) template({ $capture: term.slice(8) })
          else assert(false, '模板引用无效')
        }
      }
    }
    template([r.path, r.query, r.headers, b])
  }
  function stages(items: Provider['prepare'] = []) {
    assert(Array.isArray(items) && items.length <= 5, '请求配置无效')
    for (const s of items) {
      assert(plain(s) && plain(s.output), '请求配置无效')
      request(s.request)
      if (s.output.success) match(s.output.success)
      if (s.output.error) match(s.output.error)
      capture(s.output.captures)
    }
  }
  stages(p.prepare)
  request(p.request, ws)
  const { response: res, session, poll } = p
  const audio = res.audio
  assert(
    ['raw', 'base64', 'hex', 'url', 'zip_url'].includes(audio.decode) &&
      (audio.decode === 'raw'
        ? p.transport === 'http' || ws || poll?.result_request
        : validPointer(audio.pointer)),
    '音频提取配置无效',
  )
  if (audio.format === 'pcm') assert(audio.pcm, '音频提取配置无效')
  if (audio.format != null)
    assert(
      ['mp3', 'wav', 'flac', 'ogg', 'opus', 'aac', 'm4a', 'webm', 'pcm'].includes(audio.format),
      '音频提取配置无效',
    )
  if (audio.mime_pointer != null) assert(validPointer(audio.mime_pointer), '音频提取配置无效')
  if (audio.pcm) {
    const { sample_rate, channels, bits } = audio.pcm
    assert(
      Number.isInteger(sample_rate) &&
        sample_rate >= 8000 &&
        sample_rate <= 192000 &&
        Number.isInteger(channels) &&
        channels >= 1 &&
        channels <= 8 &&
        [8, 16, 24, 32].includes(bits),
      '音频提取配置无效',
    )
  }
  if (res.http_status)
    assert(
      Array.isArray(res.http_status) &&
        res.http_status.every((n) => Number.isInteger(n) && n >= 100 && n <= 599),
      '请求配置无效',
    )
  if (res.use_summary) assert(res.summary, '音频提取配置无效')
  if (limit?.measure === 'rendered_body')
    assert(p.request.body && !['empty', 'multipart'].includes(p.request.body.kind), '输入限制无效')
  for (const condition of [
    res.success,
    res.error,
    res.summary,
    res.complete,
    p.submit?.success,
    p.submit?.error,
    poll?.failed,
    session?.ready,
  ])
    if (condition) match(condition)
  if (ws) {
    assert(
      session &&
        Array.isArray(session.input) &&
        session.input.length &&
        res.complete &&
        Array.isArray(session.start ?? []) &&
        Array.isArray(session.finish ?? []) &&
        (audio.decode !== 'raw' || session.binary_audio),
      'WebSocket 会话配置无效',
    )
    template([session.start, session.input, session.finish])
  } else assert(!session, 'WebSocket 会话配置无效')
  assert(reads, '模板缺少正文输入')
  if (p.transport === 'async') {
    assert(
      poll &&
        p.submit?.captures?.[poll.task_id] &&
        Number.isInteger(poll.interval_seconds ?? 2) &&
        (poll.interval_seconds ?? 2) >= 1 &&
        (poll.interval_seconds ?? 2) <= 120,
      '轮询配置无效',
    )
    match(poll.done)
    capture(p.submit.captures)
    request(poll.request)
    capture(poll.captures)
    stages(poll.prepare_result)
    if (poll.result_request) request(poll.result_request)
  } else assert(!poll && !p.submit, '轮询配置无效')
  return p
}
