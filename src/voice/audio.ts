import { unzipSync } from 'fflate'
import { assert, Problem } from '../infra/common'
import type { AudioSpec } from './types'

export const maxBytes = 32 * 1024 * 1024
export function decode(encoded: string, hex: boolean) {
  if (hex) {
    assert(encoded.length % 2 === 0 && /^[0-9a-f]+$/i.test(encoded), '无效的音频数据')
    const bytes = new Uint8Array(encoded.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(encoded.slice(i * 2, i * 2 + 2), 16)
    return bytes
  }
  try {
    const s = atob(encoded.replace(/^data:audio\/[^,]+,/, ''))
    const bytes = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
    return bytes
  } catch {
    throw new Problem('无效的音频数据')
  }
}

export class Chunks {
  private parts: Uint8Array[] = []
  private size = 0
  add(part: Uint8Array) {
    this.size += part.byteLength
    assert(this.size <= maxBytes, '响应超过大小限制')
    this.parts.push(part)
  }
  bytes() {
    assert(this.size > 0, '未收到音频')
    const bytes = new Uint8Array(this.size)
    let pos = 0
    for (const part of this.parts) {
      bytes.set(part, pos)
      pos += part.length
    }
    return bytes
  }
}
export async function binary(r: Response) {
  assert(r.body, '缺少响应正文')
  const chunks = new Chunks()
  const reader = r.body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      chunks.add(value)
    }
    return chunks.bytes()
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function wav(bytes: Uint8Array, pcm: NonNullable<AudioSpec['pcm']>) {
  const { bits, sample_rate: rate, channels } = pcm
  const width = bits / 8,
    align = channels * width
  assert(
    [8, 16, 24, 32].includes(bits) &&
      Number.isInteger(rate) &&
      rate >= 1000 &&
      rate <= 384000 &&
      Number.isInteger(channels) &&
      channels >= 1 &&
      channels <= 8 &&
      bytes.length % align === 0,
    '无效的音频数据',
  )
  const data = new Uint8Array(44 + bytes.length)
  const view = new DataView(data.buffer)
  function word(at: number, n: number) {
    view.setUint16(at, n, true)
  }
  function dword(at: number, n: number) {
    view.setUint32(at, n, true)
  }
  data.set(new TextEncoder().encode('RIFF    WAVEfmt '))
  data.set([100, 97, 116, 97], 36)
  dword(4, 36 + bytes.length)
  dword(16, 16)
  word(20, 1)
  word(22, channels)
  dword(24, rate)
  dword(28, rate * align)
  word(32, align)
  word(34, bits)
  dword(40, bytes.length)
  for (let i = 0; i < bytes.length; i += width) {
    for (let j = 0; j < width; j++) data[44 + i + j] = bytes[i + (pcm.big_endian ? width - 1 - j : j)]
    if (Boolean(pcm.unsigned) !== (bits === 8)) data[44 + i + width - 1] ^= 128
  }
  return data
}
export function audioBlob(bytes: Uint8Array, spec: AudioSpec, contentType = '') {
  assert(bytes.length > 0, '未收到音频')
  if (spec.decode === 'zip_url') {
    let selected = ''
    const files = unzipSync(bytes, {
      filter: (f) => {
        if (
          spec.archive_entry
            ? f.name !== spec.archive_entry
            : !/\.(mp3|wav|flac|ogg|aac|m4a|webm|opus)$/i.test(f.name)
        )
          return false
        assert(!selected && f.originalSize <= maxBytes, '音频提取配置无效')
        selected = f.name
        return true
      },
    })
    bytes = files[selected]
    assert(bytes?.length > 0, '未收到音频')
  }
  if (spec.pcm) return new Blob([wav(bytes, spec.pcm)], { type: 'audio/wav' })
  const types: Record<string, string> = {
    mp3: 'mpeg',
    wav: 'wav',
    flac: 'flac',
    ogg: 'ogg',
    opus: 'ogg',
    aac: 'aac',
    m4a: 'mp4',
    webm: 'webm',
  }
  const mime = types[spec.format ?? '']
  const type = mime ? 'audio/' + mime : /^audio\//i.test(contentType) ? contentType : ''
  return new Blob([bytes.slice()], { type })
}
