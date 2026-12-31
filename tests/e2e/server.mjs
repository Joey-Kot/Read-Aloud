import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'

// PCM silence makes the browser's real decoder, pause, seek and ended events
// testable without using an external voice service or an audio fixture.
function wave(seconds) {
  const size = Math.round(seconds * 8000) * 2
  const bytes = Buffer.alloc(44 + size)
  bytes.write('RIFF')
  bytes.writeUInt32LE(size + 36, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(size, 40)
  return bytes
}
export const story = [
  '沿河散步',
  '清晨，我沿着河堤上的小路往北走。薄雾还没有散去，水面泛着银白色的光。',
  '桥下有一只白鹭。它一动不动地站在浅水里，像在等着什么。',
  '一阵风吹来，芦苇沙沙作响。白鹭忽然展开翅膀，掠过水面，落在对岸的一块石头上。',
  '过了桥，小路就变得窄了。路边的野花挂着露珠，几只麻雀从草丛里飞了出来。',
  '再往前，就是老渡口了。',
  '渡口的木船',
  '河的尽头',
]
const html =
  '<!doctype html><html lang="zh"><meta charset="utf-8"><title>沿河散步 · 随笔</title>' +
  '<body><nav>目录 <b>首页</b></nav><main><h1>' +
  story[0] +
  '</h1>' +
  '<style>.ghost{visibility:hidden}</style><div hidden>Hidden</div><p style="opacity:0">Invisible</p>' +
  '<p class="ghost">Invisible</p><p style="clip-path:inset(50%)">Clipped</p><textarea>Private</textarea><input value="Private">' +
  story
    .slice(1)
    .map((p) => '<p>' + p + '</p>')
    .join('') +
  '</main><footer>版权<br>关于</footer><details><summary>注释</summary>隐藏注释</details>' +
  '<script>document.querySelector("footer").attachShadow({mode:"open"}).innerHTML="<slot></slot><p class=in-shadow>Shadow</p>"</script></body></html>'
export async function local() {
  const requests = [],
    texts = [],
    sockets = []
  let base,
    delay = 0
  const regular = wave(4),
    fast = wave(0.3)
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(req.url === '/empty' ? '<html><body></body></html>' : html)
      return
    }
    let raw = ''
    req.setEncoding('utf8')
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    if (req.url === '/v1/chat/completions') {
      texts.push(body)
      const content = body.messages[1].content.startsWith('Reply')
        ? { ok: true }
        : {
            status: 'ready',
            provider: {
              schema_version: 1,
              name: 'Stream voice',
              transport: 'sse',
              auth: { kind: 'header', name: 'X-Auth', credential_ref: 'key' },
              options: {
                voice: { type: 'select', label: 'Voice', choices: ['alloy', 'echo'], default: 'echo' },
              },
              request: {
                method: 'POST',
                url: base + '/events',
                body: {
                  kind: 'json',
                  value: { input: { $input: 'segment_text' }, voice: { $option: 'voice' } },
                },
              },
              response: {
                audio: { decode: 'base64', pointer: '/audio', format: 'wav' },
                complete: { pointer: '/_event', equals: 'end' },
              },
            },
          }
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }],
        }),
      )
      return
    }
    const entry = {
      time: Date.now(),
      auth: req.headers.authorization || req.headers['x-auth'],
      body,
      url: req.url,
    }
    requests.push(entry)
    if (req.url === '/events') {
      res.setHeader('content-type', 'text/event-stream')
      res.end(
        'data: ' +
          JSON.stringify({ audio: regular.toString('base64') }) +
          '\n\nevent: end\ndata: {}\n\n',
      )
      return
    }
    if (delay) await new Promise((done) => setTimeout(done, delay))
    res.setHeader('content-type', 'audio/wav')
    res.end(body.input === story.at(-2) ? fast : regular)
  })
  const ws = new WebSocketServer({ server })
  ws.on('connection', (conn, req) => {
    conn.send(JSON.stringify({ state: 'ready' }))
    conn.on('message', (data) => {
      sockets.push({ auth: req.headers.authorization, input: JSON.parse(data) })
      conn.send(fast)
      conn.send(JSON.stringify({ state: 'end' }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + server.address().port
  return {
    base,
    requests,
    sockets,
    texts,
    delay: (ms) => {
      delay = ms
    },
    close() {
      ws.close()
      server.closeAllConnections()
      server.close()
    },
  }
}
