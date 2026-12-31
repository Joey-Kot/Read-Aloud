import { assert, hostPattern, Problem, sleep, uuid } from '../infra/common'
import { send, type Network } from '../infra/network'
import { authorize } from './auth'
import { audioBlob, binary } from './audio'
import { authFor, parseProvider, parameters, targets } from './provider'
import { capacity, prepare, type Context } from './render'
import { agrees, capture, check, readJSON, Track } from './response'
import { socket } from './socket'
import type { Engine, Provider, RequestSpec, Secrets } from './types'

// A service can return a signed CDN URL. Never forward synthesis credentials
// to that URL; let a user authorize a new host from the preview UI.
export class DownloadPermission extends Problem {
  constructor(readonly origin: string) {
    super('请先在引擎试听中授权音频下载站点')
  }
}
async function download(address: string, signal: AbortSignal, net: Network) {
  const url = new URL(address)
  assert(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password, '无效的下载地址')
  if (!(await chrome.permissions.contains({ origins: [hostPattern(address)] })))
    throw new DownloadPermission(url.origin)
  return send(address, { method: 'GET' }, signal, net, binary, '音频下载')
}

export async function synthesize(
  row: Engine,
  keys: Secrets,
  text: string,
  net: Network,
  outer: AbortSignal,
) {
  outer.throwIfAborted()
  const p = parseProvider(row.provider)
  const values = parameters(p, row.values)
  assert(text.trim() && capacity(row)(text), '请缩短试听文本')
  const origins = [...new Set(targets(p, values).map(hostPattern))]
  assert(await chrome.permissions.contains({ origins }), '未获得目标站点权限，请在设置中重新授权')
  outer.throwIfAborted()
  const ctrl = new AbortController()
  const signal = ctrl.signal
  const abort = () => ctrl.abort()
  outer.addEventListener('abort', abort, { once: true })
  // Per-request timeouts are enforced inside send, independently of the
  // overall workflow deadline (important for polls, backoff and retries).
  let seconds = p.timeout_seconds ?? (p.transport === 'async' || p.transport === 'websocket' ? 120 : 0)
  if (p.transport === 'websocket' && net.timeout_enabled)
    seconds = Math.min(seconds, net.timeout_seconds)
  const timer = seconds ? setTimeout(abort, seconds * 1000) : undefined
  const ctx: Context = { text, values, captures: {}, id: uuid() }
  const track = new Track(p.response)

  async function authorized(r: RequestSpec) {
    const req = prepare(r, ctx)
    await authorize(req, authFor(p, r), keys, net, signal)
    return req
  }
  async function http<T>(r: RequestSpec, reader: (res: Response) => Promise<T>, submit = false) {
    const { url, method, headers, body } = await authorized(r)
    return send(
      url.href,
      { method, headers, body },
      signal,
      net,
      reader,
      '语音 API',
      !submit || !!r.idempotency_header || method === 'PUT',
    )
  }
  async function stages(items: Provider['prepare'] = []) {
    for (const { request, output } of items)
      await http(request, async (r) => {
        const data = await readJSON(r, output)
        check(output, data)
        capture(ctx.captures, output.captures, data, r.headers)
      })
  }
  async function readAudio(r: Response) {
    const { http_status, audio } = p.response
    assert(!http_status?.length || http_status.includes(r.status), '语音服务返回了非预期状态')
    if (audio.decode === 'raw') {
      const mime = r.headers.get('content-type') ?? ''
      assert(!/json|text\/html/i.test(mime), '语音服务返回错误，请核对参数与凭据')
      return audioBlob(await binary(r), audio, mime)
    }
    if (p.transport === 'http' || p.transport === 'async') track.push(await readJSON(r), true)
    else await track.stream(r, p.transport)
  }
  async function poll() {
    const { submit, poll } = p
    assert(submit && poll, '轮询配置无效')
    await http(
      p.request,
      async (r) => {
        const value = await readJSON(r, submit)
        check(submit, value)
        capture(ctx.captures, submit.captures, value, r.headers)
      },
      true,
    )
    for (;;) {
      await sleep((poll.interval_seconds ?? 2) * 1000, signal)
      const { result, headers } = await http(poll.request, async (r) => ({
        result: await readJSON(r),
        headers: r.headers,
      }))
      check({ error: poll.failed }, result)
      if (!agrees(poll.done, result)) continue
      capture(ctx.captures, poll.captures, result, headers)
      await stages(poll.prepare_result)
      if (poll.result_request) return http(poll.result_request, readAudio)
      track.push(result, true)
      return
    }
  }

  try {
    await stages(p.prepare)
    if (p.transport === 'websocket') {
      await socket(await authorized(p.request), p.session!, ctx, track, net, signal)
    } else {
      const blob = p.transport === 'async' ? await poll() : await http(p.request, readAudio)
      if (blob) return blob
    }
    const { bytes, mime } = await track.finish((address) => download(address, signal, net))
    return audioBlob(bytes, p.response.audio, mime)
  } catch (e) {
    outer.throwIfAborted()
    if (signal.aborted) throw new Problem('等待超时', '语音 API')
    throw e
  } finally {
    clearTimeout(timer)
    outer.removeEventListener('abort', abort)
    abort()
  }
}
