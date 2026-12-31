import { it, describe, expect } from 'vitest'
import { zipSync } from 'fflate'
import { capacity, prepare, render } from '../../src/voice/render'
import { compatible, parameters, parseProvider, voiceBinding, targets } from '../../src/voice/provider'
import { capture, objects, Track } from '../../src/voice/response'
import { audioBlob } from '../../src/voice/audio'
import type { Engine, Provider } from '../../src/voice/types'
import { generate } from '../../src/text-api/generate'
import { presets } from '../../src/text-api/presets'
import { textProfile, textRequest } from '../../src/text-api/client'
import { readOutput } from '../../src/text-api/response'

const base = { base_url: 'https://api.test/v1/', model: 'foo', voice: 'voice' }
const provider = compatible('Local', base, true)
const row: Engine = { id: 'one', revision: 1, remember: false, values: {}, provider }
const ctx = { text: 'A & 中文 <>', values: { voice: 'test' }, captures: {}, id: 'test' }
describe('Provider contract', () => {
  it('uses the Studio endpoint convention and omits disabled fields', () => {
    const req = prepare(parseProvider(provider).request, ctx)
    expect(req.url.href).toBe('https://api.test/v1/audio/speech')
    expect(JSON.parse(String(req.body))).toEqual({ input: ctx.text, model: 'foo', voice: 'voice' })
    const custom = compatible(
      'test',
      {
        ...base,
        base_url: req.url.href + '/',
        instructions: 'warm',
        speed: 0.8,
        response_format: 'wav',
      },
      false,
    )
    expect(custom.request.url).toBe(req.url.href)
    expect(JSON.parse(String(prepare(custom.request, ctx).body))).toMatchObject({
      speed: 0.8,
      response_format: 'wav',
      instructions: 'warm',
    })
  })
  it('binds credentials to endpoints independent of chrome.storage property order', () => {
    const permuted: Provider = { ...provider, auth: { credential_ref: 'api_key', kind: 'bearer' } }
    expect(voiceBinding({ ...row, provider: permuted })).toEqual(voiceBinding(row))
    permuted.request = { ...provider.request, url: 'https://second.test/' }
    expect(voiceBinding({ ...row, provider: permuted })).not.toEqual(voiceBinding(row))
  })
  it('resolves option types, conditions, path escaping and subdomains', () => {
    const p = parseProvider({
      ...provider,
      request: { ...provider.request, subdomain: { $option: 'tenant' }, path: [{ $option: 'tenant' }] },
      options: {
        tenant: { type: 'text', label: 'Tenant', required: true },
        mode: { type: 'select', choices: ['on', 'off'], label: 'Mode', default: 'off' },
        volume: {
          type: 'number',
          label: 'Volume',
          min: 0,
          max: 1,
          when: { option: 'mode', equals: 'on' },
        },
      },
    })
    const v = parameters(p, { tenant: 'demo', volume: 4 })
    expect(v).toEqual({ tenant: 'demo', mode: 'off' })
    expect(targets(p, v)).toEqual(['https://demo.api.test/v1/audio/speech'])
    expect(() => targets(p, { tenant: 'a.b' })).toThrow()
    expect(() => parameters(p, { ...v, mode: 'on', volume: 2 })).toThrow()
    const req = prepare({ ...p.request, path: ['x/y'] }, { ...ctx, values: v })
    expect(req.url.pathname).toMatch(/x%2Fy$/)
  })
  it('supports SSML escaping, base64 input and rendered byte limits', () => {
    const p: Provider = {
      ...provider,
      request: { ...provider.request, body: { kind: 'ssml', template: '<s>{{segment_text}}</s>' } },
      input_limit: { unit: 'utf8_bytes', measure: 'rendered_body', max_exclusive: 13 },
    }
    expect(prepare(p.request, ctx).body).toEqual('<s>A &amp; 中文 &lt;&gt;</s>')
    expect(capacity({ ...row, provider: p })('中')).toBe(true)
    expect(capacity({ ...row, provider: p })('中文')).toBe(false)
    expect(render({ $encode: { as: 'base64', value: { $input: 'segment_text' } } }, ctx)).toBe(
      Buffer.from(ctx.text).toString('base64'),
    )
  })
  it('rejects invalid origins, references and credential inheritance', () => {
    expect(() => compatible('test', { ...base, base_url: 'file:///key' }, true)).toThrow()
    expect(() =>
      parseProvider({
        ...provider,
        prepare: [{ request: { method: 'GET', url: 'https://other.test/' }, output: {} }],
      }),
    ).toThrow()
    expect(() =>
      parseProvider({
        ...provider,
        request: { ...provider.request, headers: { x: { $capture: 'missing' } } },
      }),
    ).toThrow()
    expect(() =>
      parseProvider({ ...provider, request: { ...provider.request, body: { kind: 'empty' } } }),
    ).toThrow()
    expect(() => parseProvider({ ...provider, transport: 'sse' })).toThrow()
  })
  it('reads escaped JSON pointers, captured headers and adjacent JSON objects', () => {
    const target = {}
    capture(
      target,
      { x: { pointer: '/a~1b/0/~0' }, y: { header: 'Task-ID' } },
      { 'a/b': [{ '~': 'OK' }] },
      new Headers({ 'task-id': 'T' }),
    )
    expect(target).toEqual({ x: 'OK', y: 'T' })
    const a = { nested: { top: 'a "}" text { \\' } }
    expect([...objects(JSON.stringify(a) + ' {"b":1}')]).toEqual([a, { b: 1 }])
    expect(() => [...objects('{"a":1')]).toThrow()
  })
  it('rejects truncated streams and avoids appending duplicate summaries', async () => {
    const spec = {
      audio: { decode: 'hex' as const, pointer: '/chunk' },
      summary: { pointer: '/type', equals: 'summary' },
      complete: { pointer: '/_event', equals: 'done' },
    }
    const output = new Track(spec)
    output.push({ chunk: 'aa' })
    await expect(output.finish(async () => new Uint8Array())).rejects.toThrow()
    await output.stream(
      new Response('data: {"chunk":"bb"}\n\nevent: done\ndata: {"type":"summary","chunk":"aabb"}\n\n'),
      'sse',
    )
    const { bytes } = await output.finish(async () => new Uint8Array())
    expect([...bytes]).toEqual([170, 187])
  })
  it('unpacks the named track and wraps raw PCM for the browser', async () => {
    const zip = zipSync({ 'audio.pcm': new Uint8Array([1, 2, 3, 4]) })
    const blob = audioBlob(zip, {
      decode: 'zip_url',
      archive_entry: 'audio.pcm',
      pcm: { sample_rate: 8000, bits: 16, channels: 1, big_endian: true },
    })
    const wav = Buffer.from(await blob.arrayBuffer())
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(24)).toBe(8000)
    expect([...wav.subarray(44)]).toEqual([2, 1, 4, 3])
  })
})

describe('Text API', () => {
  it('renders all presets with a populated model and endpoint', () => {
    expect(presets.length).toBe(25)
    for (const preset of presets) {
      const profile = {
        ...textProfile(preset.id),
        model: 'm',
        project: 'p',
        location: 'us',
        endpoint: preset.base || 'https://example.com',
      }
      const req = textRequest(profile, 'k', 'system', 'hello')
      expect(req.url).not.toContain('{')
      expect(JSON.stringify(req.body)).toContain('hello')
    }
  })
  it('handles delta events and rejects truncated outputs', async () => {
    const data = 'data: {"choices":[{"delta":{"content":"abc"}}]}\r\n\r\n'
    await expect(
      readOutput(
        'chat',
        new Response(data + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }),
        true,
      ),
    ).resolves.toBe('abc')
    await expect(
      readOutput('chat', new Response(data, { headers: { 'content-type': 'text/event-stream' } }), true),
    ).rejects.toThrow()
  })
  it('generates with redacted examples and at most one repair', async () => {
    let calls = 0
    const result = await generate('Bearer hidden-123', 'speed', 'zh', async (system, data) => {
      expect(system).toContain('interface Provider')
      expect(data).not.toContain('hidden-123')
      if (!calls++) return '{}'
      return JSON.stringify({ status: 'ready', provider })
    })
    expect(result.status).toBe('ready')
    expect(calls).toBe(2)
  })
})
