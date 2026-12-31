import { assert, plain } from '../infra/common'
import { resolved, parameters } from './provider'
import type { Engine, RequestSpec, Values, Limit } from './types'

export interface Context {
  text: string
  values: Values
  captures: Values
  id: string
}
export function scalar(v: unknown) {
  assert(v != null, '请求配置无效')
  return typeof v === 'string' ? v : JSON.stringify(v)
}
export const utf8 = (s: string) => new TextEncoder().encode(s)
export function base64(bytes: Uint8Array) {
  let value = ''
  for (let i = 0; i < bytes.length; i += 8192)
    value += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(value)
}
export function render(t: unknown, ctx: Context): unknown {
  if (Array.isArray(t)) return t.map((v) => render(v, ctx)).filter((v) => v !== undefined)
  if (!plain(t)) return t
  if (Object.hasOwn(t, '$input')) return ctx.text
  if (Object.hasOwn(t, '$task')) return ctx.id
  if (Object.hasOwn(t, '$option')) return ctx.values[t.$option]
  if (Object.hasOwn(t, '$capture')) {
    assert(Object.hasOwn(ctx.captures, t.$capture), '缺少前一阶段的输出')
    return ctx.captures[t.$capture]
  }
  if (t.$encode) {
    const v = render(t.$encode.value, ctx)
    if (v === undefined) return
    const s = scalar(v)
    return t.$encode.as === 'base64'
      ? base64(utf8(s))
      : encodeURIComponent(s).replace(
          /[!'()*._~-]/g,
          (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
        )
  }
  return Object.fromEntries(
    Object.entries(t)
      .map(([k, v]) => [k, render(v, ctx)])
      .filter(([, v]) => v !== undefined),
  )
}

function fields(spec: Values = {}, r: RequestSpec, ctx: Context) {
  const out = new URLSearchParams()
  for (const [k, v] of Object.entries(render(spec, ctx) as Values)) {
    if (Array.isArray(v) && r.array_encoding === 'csv') out.append(k, v.map(scalar).join(','))
    else if (Array.isArray(v) && r.array_encoding !== 'json')
      v.forEach((item) => out.append(k, scalar(item)))
    else out.append(k, scalar(v))
  }
  return out
}
function bodyFor(r: RequestSpec, ctx: Context, headers: Headers) {
  const b = r.body
  if (!b || b.kind === 'empty') return
  function mime(value: string) {
    if (!headers.has('Content-Type')) headers.set('Content-Type', value)
  }
  switch (b.kind) {
    case 'text':
      mime('text/plain; charset=utf-8')
      return scalar(render(b.value, ctx))
    case 'json':
      mime('application/json')
      return JSON.stringify(render(b.value, ctx))
    case 'form':
      mime('application/x-www-form-urlencoded')
      return fields(b.fields, r, ctx)
    case 'ssml': {
      mime('application/ssml+xml')
      const escapes: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        "'": '&apos;',
        '"': '&quot;',
      }
      return b.template.replace(/\{\{([^{}]+)\}\}/g, (_, term: string) => {
        const v =
          term === 'segment_text'
            ? ctx.text
            : term.startsWith('option.')
              ? ctx.values[term.slice(7)]
              : ctx.captures[term.slice(8)]
        return scalar(v).replace(/[&<>'"]/g, (c) => escapes[c])
      })
    }
    case 'multipart': {
      headers.delete('Content-Type') // the browser must supply the boundary
      const form = new FormData()
      for (const [key, value] of fields(b.fields, r, ctx)) form.append(key, value)
      for (const file of b.files ?? [])
        form.append(
          file.field,
          new Blob([scalar(render(file.value, ctx))], { type: file.mime }),
          file.filename,
        )
      return form
    }
  }
}

export function prepare(r: RequestSpec, ctx: Context) {
  const url = resolved(r, ctx.values)
  for (const part of render(r.path ?? [], ctx) as unknown[]) {
    const segment = scalar(part)
    assert(segment !== '.' && segment !== '..', '请求配置无效')
    url.pathname = url.pathname.replace(/\/$/, '') + '/' + encodeURIComponent(segment)
  }
  for (const [k, v] of fields(r.query, r, ctx)) url.searchParams.append(k, v)
  const headers = new Headers()
  for (const [key, value] of Object.entries(render(r.headers ?? {}, ctx) as Values))
    headers.set(key, scalar(value))
  if (r.idempotency_header) headers.set(r.idempotency_header, ctx.id)
  const body = bodyFor(r, ctx, headers)
  return { url, method: r.method, headers, body }
}
export type Prepared = ReturnType<typeof prepare>

function count(s: string, unit: Limit['unit']) {
  if (unit === 'utf8_bytes') return utf8(s).length
  let length = 0
  for (const c of s)
    length +=
      unit === 'minimax_chinese' &&
      /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u.test(c)
        ? 2
        : 1
  return length
}
export function capacity(row: Engine) {
  const p = row.provider
  const limit = p.input_limit ?? { unit: 'character', max_exclusive: 501 }
  const values = parameters(p, row.values)
  return (text: string) => {
    let value = text
    if (limit.measure === 'rendered_body') {
      const body = bodyFor(p.request, { text, values, captures: {}, id: '0'.repeat(36) }, new Headers())
      assert(body != null && !(body instanceof FormData), '输入限制无效')
      value = body.toString()
    }
    return count(value, limit.unit) < limit.max_exclusive
  }
}
