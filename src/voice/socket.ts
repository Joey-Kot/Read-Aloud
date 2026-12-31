import { assert, Problem } from '../infra/common'
import { withHandshake } from '../extension/handshake'
import { type Network } from '../infra/network'
import { maxBytes } from './audio'
import { render, type Context, type Prepared } from './render'
import { agrees, type Track } from './response'
import type { Provider } from './types'

export async function socket(
  req: Prepared,
  session: NonNullable<Provider['session']>,
  ctx: Context,
  track: Track,
  net: Network,
  signal: AbortSignal,
) {
  let ws: WebSocket | undefined
  let sent = false,
    size = 0
  // Attach message handlers before releasing the handshake rule. The server
  // may send its ready event immediately after Upgrade.
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    const submit = (frames: unknown[] = []) => {
      for (const message of frames) ws!.send(JSON.stringify(render(message, ctx)))
    }
    function input() {
      submit(session.input)
      submit(session.finish)
      sent = true
    }
    void withHandshake(req, net, signal, async () => {
      signal.throwIfAborted()
      return new Promise<WebSocket>((opened, failed) => {
        const socket = new WebSocket(req.url, session.subprotocol || [])
        ws = socket
        socket.binaryType = 'arraybuffer'
        socket.onerror = () => failed(new Problem('WebSocket 握手失败，请核对地址和认证'))
        socket.onclose = () => {
          const error = new Problem('未收到完整的语音响应')
          failed(error)
          reject(error)
        }
        socket.onopen = () => {
          opened(socket)
          try {
            submit(session.start)
            if (!session.ready) input()
          } catch (e) {
            reject(e)
          }
        }
        socket.onmessage = ({ data }) => {
          try {
            size += typeof data === 'string' ? data.length : data.byteLength
            assert(size <= maxBytes * 2, '响应超过大小限制')
            if (typeof data !== 'string') {
              assert(session.binary_audio, '无效的音频数据')
              track.add(new Uint8Array(data))
            } else {
              const value = JSON.parse(data)
              if (!sent && agrees(session.ready, value)) input()
              if (track.push(value)) {
                assert(sent, '未收到完整的语音响应')
                resolve()
              }
            }
          } catch (e) {
            reject(e)
          }
        }
      })
    }).catch(reject)
  }).finally(() => ws?.close())
}
