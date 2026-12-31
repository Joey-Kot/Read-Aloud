export type Values = Record<string, unknown>
export type Secrets = Record<string, string>

export interface Option {
  type: 'text' | 'integer' | 'number' | 'boolean' | 'select' | 'multi_select' | 'object' | 'array'
  label: string
  required?: boolean
  default?: unknown
  min?: number
  max?: number
  choices?: unknown[]
  when?: { option: string; equals: unknown }
}
export interface Limit {
  unit: 'character' | 'utf8_bytes' | 'minimax_chinese'
  max_exclusive: number
  measure?: 'segment_text' | 'rendered_body'
}
export type Auth =
  | { kind: 'none' }
  | ({ credential_ref: string } & (
      | { kind: 'bearer' }
      | { kind: 'basic'; username: string }
      | { kind: 'header' | 'query' | 'form'; name: string }
      | { kind: 'oauth_client'; client_id: string; token_url: string; scope?: string }
      | { kind: 'google_service_account'; scope?: string }
      | { kind: 'sig_v4'; access_key_ref: string; region: string; service: string; token_ref?: string }
      | { kind: 'tc3'; secret_id_ref: string; service: string; token_ref?: string }
      | { kind: 'xfyun'; api_key_ref: string }
    ))
export type Body =
  | { kind: 'empty' }
  | { kind: 'json' | 'text'; value: unknown }
  | { kind: 'ssml'; template: string }
  | { kind: 'form'; fields: Values }
  | {
      kind: 'multipart'
      fields?: Values
      files?: { field: string; filename: string; mime: string; value: unknown }[]
    }
export interface RequestSpec {
  url: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  auth?: Auth
  subdomain?: { $option: string }
  path?: unknown[]
  headers?: Values
  query?: Values
  array_encoding?: 'repeat' | 'csv' | 'json'
  body?: Body
  idempotency_header?: string
}
export interface Match {
  pointer: string
  equals: unknown
}
export type Captures = Record<string, { pointer: string } | { header: string }>
export interface Output {
  success?: Match
  error?: Match
  error_message?: { pointer: string }
  captures?: Captures
}
interface Stage {
  request: RequestSpec
  output: Output
}
export interface AudioSpec {
  decode: 'raw' | 'base64' | 'hex' | 'url' | 'zip_url'
  pointer?: string
  format?: string
  archive_entry?: string
  mime_pointer?: string
  pcm?: { sample_rate: number; channels: number; bits: number; big_endian?: boolean; unsigned?: boolean }
}
export interface ResponseSpec extends Output {
  http_status?: number[]
  audio: AudioSpec
  complete?: Match
  summary?: Match
  use_summary?: boolean
}
export interface Provider {
  schema_version: 1
  name: string
  transport: 'http' | 'sse' | 'json_lines' | 'json_stream' | 'async' | 'websocket'
  auth?: Auth
  input_limit?: Limit
  options?: Record<string, Option>
  request: RequestSpec
  response: ResponseSpec
  prepare?: Stage[]
  submit?: Output
  poll?: {
    request: RequestSpec
    task_id: string
    done: Match
    failed?: Match
    interval_seconds?: number
    captures?: Captures
    prepare_result?: Stage[]
    result_request?: RequestSpec
  }
  session?: {
    subprotocol?: string
    start?: unknown[]
    ready?: Match
    input: unknown[]
    finish?: unknown[]
    binary_audio?: boolean
  }
  concurrency?: number
  timeout_seconds?: number
}
export interface Basic {
  base_url: string
  model: string
  voice: string
  speed?: number
  instructions?: string
  response_format?: string
}
export interface Engine {
  id: string
  revision: number
  remember: boolean
  provider: Provider
  values: Values
  basic?: Basic
}
export interface SystemVoice {
  voice: string
  rate: number
  pitch: number
  volume: number
}
