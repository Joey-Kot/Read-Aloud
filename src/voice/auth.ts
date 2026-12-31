import { assert, plain } from '../infra/common'
import { bodyText } from '../infra/http'
import { send, type Network } from '../infra/network'
import { googleToken, refs } from './provider'
import { base64, utf8, type Prepared } from './render'
import type { Auth, Secrets } from './types'

const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('')
const sha = async (text: string) => hex(await crypto.subtle.digest('SHA-256', utf8(text)))
async function hmac(key: ArrayBuffer | string, value: string) {
  const secret = await crypto.subtle.importKey(
    'raw',
    typeof key === 'string' ? utf8(key) : key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return crypto.subtle.sign('HMAC', secret, utf8(value))
}
const rfc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
const url64 = (buffer: Uint8Array) =>
  base64(buffer).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const jwt = (value: unknown) => url64(utf8(JSON.stringify(value)))

type Exchange = Extract<Auth, { kind: 'oauth_client' | 'google_service_account' }>
async function token(auth: Exchange, secret: string, network: Network, signal: AbortSignal) {
  const form = new URLSearchParams()
  let url = googleToken
  if (auth.kind === 'oauth_client') {
    url = auth.token_url
    form.set('grant_type', 'client_credentials')
    form.set('client_id', auth.client_id)
    form.set('client_secret', secret)
    if (auth.scope) form.set('scope', auth.scope)
  } else {
    const account: unknown = JSON.parse(secret)
    assert(plain(account) && account.private_key && account.client_email, '认证配置无效')
    const iat = Math.floor(Date.now() / 1000)
    const claims = {
      iss: account.client_email,
      scope: auth.scope ?? 'https://www.googleapis.com/auth/cloud-platform',
      aud: url,
      iat,
      exp: iat + 3600,
    }
    const value = jwt({ alg: 'RS256', typ: 'JWT' }) + '.' + jwt(claims)
    const der = atob(account.private_key.replace(/-----[^-]+-----|\s/g, ''))
    const key = await crypto.subtle.importKey(
      'pkcs8',
      Uint8Array.from(der, (c) => c.charCodeAt(0)),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(value))
    form.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer')
    form.set('assertion', value + '.' + url64(new Uint8Array(signature)))
  }
  const result = await send(url, { method: 'POST', body: form }, signal, network, async (r) =>
    JSON.parse(await bodyText(r)),
  )
  assert(typeof result.access_token === 'string' && result.access_token, '认证配置无效')
  return result.access_token as string
}

async function sign(
  req: Prepared,
  a: Extract<Auth, { kind: 'sig_v4' | 'tc3' }>,
  keys: Secrets,
  now: Date,
) {
  const { url, headers, body, method } = req
  assert(!(body instanceof FormData), '认证配置无效')
  const aws = a.kind === 'sig_v4'
  const id = keys[aws ? a.access_key_ref : a.secret_id_ref]
  const date = now.toISOString().slice(0, 10)
  const stamp = aws
    ? now.toISOString().replace(/[-:]|\.\d{3}/g, '')
    : String(Math.floor(now.getTime() / 1000))
  const signed = new Map([['host', url.host]])
  let path = url.pathname
  if (a.token_ref) headers.set(aws ? 'x-amz-security-token' : 'x-tc-token', keys[a.token_ref])
  if (aws) {
    headers.set('x-amz-date', stamp)
    url.search = [...url.searchParams]
      .map(([k, v]) => rfc(k) + '=' + rfc(v))
      .sort()
      .join('&')
    path = path.split('/').map(rfc).join('/')
    for (const [k, v] of headers)
      if (k === 'content-type' || k.startsWith('x-amz-')) signed.set(k, v.trim().replace(/\s+/g, ' '))
  } else {
    assert(headers.has('content-type') && headers.has('x-tc-action') && path === '/', '认证配置无效')
    headers.set('x-tc-timestamp', stamp)
    for (const k of ['content-type', 'x-tc-action']) signed.set(k, headers.get(k)!.trim().toLowerCase())
  }
  const names = [...signed.keys()].sort()
  const canonical = [
    method,
    path,
    url.search.slice(1),
    names.map((k) => k + ':' + signed.get(k) + '\n').join(''),
    names.join(';'),
    await sha(body?.toString() ?? ''),
  ].join('\n')
  const scope = aws
    ? [stamp.slice(0, 8), a.region, a.service, 'aws4_request']
    : [date, a.service, 'tc3_request']
  const scheme = aws ? 'AWS4-HMAC-SHA256' : 'TC3-HMAC-SHA256'
  const content = [scheme, stamp, scope.join('/'), await sha(canonical)].join('\n')
  let key: ArrayBuffer | string = (aws ? 'AWS4' : 'TC3') + keys[a.credential_ref]
  for (const part of scope) key = await hmac(key, part)
  const signature = hex(await hmac(key, content))
  headers.set(
    'Authorization',
    scheme +
      ' Credential=' +
      id +
      '/' +
      scope.join('/') +
      ', SignedHeaders=' +
      names.join(';') +
      ', Signature=' +
      signature,
  )
}

export async function authorize(
  req: Prepared,
  a: Auth,
  keys: Secrets,
  net: Network,
  signal: AbortSignal,
  now = new Date(),
) {
  if (a.kind === 'none') return
  for (const key of refs(a)) assert(keys[key]?.trim(), '请填写凭据')
  const { headers, url, body } = req
  const v = keys[a.credential_ref]
  switch (a.kind) {
    case 'bearer':
      headers.set('Authorization', 'Bearer ' + v)
      break
    case 'header':
      headers.set(a.name, v)
      break
    case 'query':
      url.searchParams.set(a.name, v)
      break
    case 'basic':
      headers.set('Authorization', 'Basic ' + base64(utf8(a.username + ':' + v)))
      break
    case 'form':
      assert(body instanceof URLSearchParams, '认证配置无效')
      body.set(a.name, v)
      break
    case 'oauth_client':
    case 'google_service_account':
      headers.set('Authorization', 'Bearer ' + (await token(a, v, net, signal)))
      break
    case 'sig_v4':
    case 'tc3':
      await sign(req, a, keys, now)
      break
    case 'xfyun': {
      const date = now.toUTCString()
      const signature = base64(
        new Uint8Array(
          await hmac(v, 'host: ' + url.host + '\ndate: ' + date + '\nGET ' + url.pathname + ' HTTP/1.1'),
        ),
      )
      const auth =
        'api_key="' +
        keys[a.api_key_ref] +
        '", algorithm="hmac-sha256", headers="host date request-line", signature="' +
        signature +
        '"'
      url.search = new URLSearchParams({
        host: url.host,
        date,
        authorization: base64(utf8(auth)),
      }).toString()
    }
  }
}
