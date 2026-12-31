import { afterEach, expect, it, vi } from 'vitest'
import { networkDefaults, send } from '../../src/infra/network'
import { synthesize } from '../../src/voice/execute'
import type { Provider } from '../../src/voice/types'
import { systemPlayer } from '../../src/reading/player'

const net = { ...networkDefaults, request_interval_ms: 0 }
const url = 'https://voice.test/speech'
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('retries transient HTTP errors but not duplicate non-idempotent submissions', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(new Response('ok'))
    .mockResolvedValueOnce(new Response('', { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  const settings = { ...net, retry_enabled: true, max_retries: 1, retry_delay_seconds: 0 }
  const get = (safe: boolean) =>
    send(url, { method: 'POST' }, new AbortController().signal, settings, (r) => r.text(), 'voice', safe)
  expect(await get(true)).toBe('ok')
  await expect(get(false)).rejects.toThrow('HTTP 503')
  expect(fetch).toHaveBeenCalledTimes(3)
})
it('propagates cancellation through retry backoff', async () => {
  const controller = new AbortController()
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '60' } }))
  vi.stubGlobal('fetch', fetch)
  const done = send(url, {}, controller.signal, { ...net, retry_enabled: true }, (r) => r.text())
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  controller.abort()
  await expect(done).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).toHaveBeenCalledOnce()
})
it('runs a complete asynchronous Provider, stripping credentials on signed downloads', async () => {
  vi.useFakeTimers()
  const provider: Provider = {
    schema_version: 1,
    name: 'Batch',
    transport: 'async',
    auth: { kind: 'bearer', credential_ref: 'token' },
    prepare: [
      {
        request: { url: url + '/prepare', method: 'POST' },
        output: { captures: { file: { header: 'File-Id' } } },
      },
    ],
    request: {
      url,
      method: 'POST',
      body: { kind: 'json', value: { file: { $capture: 'file' }, text: { $input: 'segment_text' } } },
    },
    submit: { captures: { id: { pointer: '/id' } } },
    poll: {
      request: { url: url + '/status', method: 'GET', path: [{ $capture: 'id' }] },
      task_id: 'id',
      done: { pointer: '/done', equals: true },
      interval_seconds: 1,
      failed: { pointer: '/failed', equals: true },
    },
    response: { audio: { decode: 'url', pointer: '/link', format: 'wav' } },
  }
  const permission = vi.fn(async () => true)
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { headers: { 'File-Id': 'input.txt' } }))
    .mockResolvedValueOnce(Response.json({ id: 'job/1' }))
    .mockResolvedValueOnce(Response.json({ done: false }))
    .mockResolvedValueOnce(Response.json({ done: true, link: 'https://download.test/audio?sig=once' }))
    .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])))
  vi.stubGlobal('chrome', { permissions: { contains: permission } })
  vi.stubGlobal('fetch', fetch)
  const job = synthesize(
    { id: 'batch', revision: 1, remember: false, values: {}, provider },
    { token: 'private' },
    'text',
    net,
    new AbortController().signal,
  )
  await vi.advanceTimersByTimeAsync(2100)
  expect((await job).size).toBe(3)
  expect(fetch).toHaveBeenCalledTimes(5)
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ file: 'input.txt', text: 'text' })
  expect(fetch.mock.calls[2][0]).toBe(url + '/status/job%2F1')
  expect(fetch.mock.calls[3][1].headers.get('Authorization')).toBe('Bearer private')
  expect(fetch.mock.calls[4][1]).toMatchObject({ credentials: 'omit', redirect: 'error' })
  expect(fetch.mock.calls[4][1].headers).toBeUndefined()
  expect(permission).toHaveBeenLastCalledWith({ origins: ['https://download.test/*'] })
})
it('uses a single native utterance and discards delayed events after stop', async () => {
  const tts = { speak: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn() }
  vi.stubGlobal('chrome', { tts, runtime: {} })
  const end = vi.fn(),
    failed = vi.fn()
  const player = systemPlayer('test', { voice: '', rate: 1, pitch: 1, volume: 1 }, 'zh-CN', end, failed)
  await player.play()
  const options = tts.speak.mock.calls[0][1]
  expect(options.lang).toBe('zh-CN')
  player.pause()
  await player.play()
  expect(tts.speak).toHaveBeenCalledOnce()
  expect(tts.pause).toHaveBeenCalledOnce()
  expect(tts.resume).toHaveBeenCalledOnce()
  player.dispose()
  options.onEvent({ type: 'interrupted' })
  options.onEvent({ type: 'end' })
  expect(tts.stop).toHaveBeenCalledOnce()
  expect(end).not.toHaveBeenCalled()
  expect(failed).not.toHaveBeenCalled()
})
