import { Problem, sleep } from './common'
import { request } from './http'
export const networkDefaults = {
  prefetch: 1,
  concurrency_enabled: true,
  concurrency: 1,
  request_interval_ms: 300,
  timeout_enabled: true,
  timeout_seconds: 120,
  retry_enabled: false,
  max_retries: 3,
  retry_delay_seconds: 0.5,
}
export type Network = typeof networkDefaults

// A short Web Lock covers dispatch, not the lifetime of the response.
// The timestamp survives service worker suspension and is shared by both windows.
export async function pace(net: Network, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!net.request_interval_ms) return
  await navigator.locks.request('read-aloud-dispatch', { signal }, async () => {
    const last = Number((await chrome.storage.session.get('dispatch')).dispatch ?? 0)
    const remaining = Math.min(net.request_interval_ms, last + net.request_interval_ms - Date.now())
    if (remaining > 0) await sleep(remaining, signal)
    signal.throwIfAborted()
    await chrome.storage.session.set({ dispatch: Date.now() })
  })
}
export async function send<T>(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  net: Network,
  read: (response: Response) => Promise<T>,
  stage = '语音 API',
  safe = true,
) {
  for (let attempt = 0; ; attempt++) {
    await pace(net, signal)
    signal.throwIfAborted()
    const ctrl = new AbortController()
    const abort = () => ctrl.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = net.timeout_enabled ? setTimeout(abort, net.timeout_seconds * 1000) : undefined
    let delay = 0
    try {
      const response = await request(url, { ...init, signal: ctrl.signal }, stage)
      return await read(response)
    } catch (error) {
      signal.throwIfAborted()
      const e = ctrl.signal.aborted ? new Problem('等待超时', stage, true, 'timeout') : error
      if (
        !(e instanceof Problem) ||
        !net.retry_enabled ||
        !e.retry ||
        attempt >= net.max_retries ||
        (!safe && e.code !== '429')
      )
        throw e
      delay = Math.max(e.retryAfterMs ?? 0, net.retry_delay_seconds * 1000 * 2 ** attempt)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      ctrl.abort()
    }
    await sleep(Math.min(2 ** 31 - 1, delay), signal)
  }
}
