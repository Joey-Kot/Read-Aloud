import { Problem } from '../infra/common'
import { pace, type Network } from '../infra/network'
import type { Prepared } from '../voice/render'

// MV3 WebSockets cannot set request headers directly. A port owns exactly
// one URL-scoped session rule until open, cancellation, or window teardown.
export function bindHandshake() {
  const dnr = chrome.declarativeNetRequest
  const reset = dnr
    .getSessionRules()
    .then((rules) => dnr.updateSessionRules({ removeRuleIds: rules.map((r) => r.id) }))
  chrome.runtime.onConnect.addListener((port) => {
    if (
      port.name !== 'tts-handshake' ||
      port.sender?.id !== chrome.runtime.id ||
      !['options.html', 'reader.html'].some(
        (p) => port.sender?.url?.split(/[?#]/)[0] === chrome.runtime.getURL(p),
      )
    )
      return
    const id = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 1000000000)
    let closed = false
    const finish = async () => {
      closed = true
      clearTimeout(timer)
      await dnr.updateSessionRules({ removeRuleIds: [id] })
    }
    const timer = setTimeout(() => {
      void finish()
      port.disconnect()
    }, 15000)
    port.onDisconnect.addListener(() => void finish())
    async function setup({ url, headers }: { url: string; headers: [string, string][] }) {
      await reset
      if (closed) return
      await dnr.updateSessionRules({
        addRules: [
          {
            id,
            priority: 1,
            condition: {
              regexFilter: '^' + url.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&') + '$',
              isUrlFilterCaseSensitive: true,
              initiatorDomains: [chrome.runtime.id],
              resourceTypes: [dnr.ResourceType.WEBSOCKET],
            },
            action: {
              type: dnr.RuleActionType.MODIFY_HEADERS,
              requestHeaders: headers.map(([header, value]) => ({
                header,
                value,
                operation: dnr.HeaderOperation.SET,
              })),
            },
          },
        ],
      })
      if (closed) await finish()
      else port.postMessage(true)
    }
    port.onMessage.addListener((message) => {
      if (message === null) void finish().then(() => port.disconnect())
      else void setup(message).catch(() => port.disconnect())
    })
  })
}

export async function withHandshake(
  req: Prepared,
  net: Network,
  signal: AbortSignal,
  open: () => Promise<WebSocket>,
) {
  // Serialize only the handshake, to prevent credentials from racing for
  // the same URL. No headers remain installed while streaming.
  return navigator.locks.request('read-aloud-ws', { signal }, async () => {
    await pace(net, signal)
    signal.throwIfAborted()
    const headers = [...req.headers]
    if (!headers.length) return open()
    const port = chrome.runtime.connect({ name: 'tts-handshake' })
    const failed = new Problem('浏览器不支持当前握手头或缺少主机权限')
    const disconnect = new Promise<void>((resolve) => port.onDisconnect.addListener(() => resolve()))
    const abort = () => port.disconnect()
    signal.addEventListener('abort', abort, { once: true })
    try {
      await new Promise<void>((resolve, reject) => {
        port.onMessage.addListener(() => resolve())
        port.onDisconnect.addListener(() => reject(failed))
        port.postMessage({ url: req.url.href, headers })
      })
      signal.throwIfAborted()
      return await open()
    } finally {
      signal.removeEventListener('abort', abort)
      try {
        port.postMessage(null)
        await disconnect
      } catch {
        /* port already closed */
      }
    }
  })
}
