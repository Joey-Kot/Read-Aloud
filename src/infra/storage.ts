import { assert } from './common'
import { networkDefaults, type Network } from './network'
import { segmentationDefaults, type Segmentation } from '../reading/segments'
import { authFor, credentialHeaders, textURL, type TextProfile } from '../text-api/profile'
import { loadRule, type Rule } from '../reading/rules'
import type { Engine, Secrets, SystemVoice } from '../voice/types'
import { stable, voiceBinding } from '../voice/provider'
import { isLanguage, type Language } from './language'

export const themes = ['system', 'light', 'dark'] as const
type Theme = (typeof themes)[number]
export interface Settings {
  theme: Theme
  language: Language
  system: SystemVoice
  engineId: string
  engines: Engine[]
  advanced: boolean
  draft?: Engine
  texts: TextProfile[]
  textId: string
  rules: Rule[]
  segmentation: Segmentation
  network: Network
}
const browserLanguage = globalThis.navigator?.language?.split('-')[0]
export const initial: Settings = {
  theme: 'system',
  language: isLanguage(browserLanguage) ? browserLanguage : 'en',
  system: { voice: '', rate: 1, pitch: 1, volume: 1 },
  engineId: 'system',
  engines: [],
  advanced: false,
  texts: [],
  textId: '',
  rules: [],
  segmentation: segmentationDefaults,
  network: networkDefaults,
}

export async function load(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings')
  const config = { ...structuredClone(initial), ...(settings as Partial<Settings>) }
  config.rules = config.rules.map(loadRule)
  return config
}
type Entry = Engine | TextProfile
export function binding(row: Entry) {
  return 'provider' in row
    ? voiceBinding(row)
    : stable([row.preset, textURL(row), authFor(row), credentialHeaders(row.headers)])
}
function vault(row: Entry) {
  return {
    area: row.remember ? chrome.storage.local : chrome.storage.session,
    key: ('provider' in row ? 'voice:' : 'text:') + row.id + ':' + row.revision,
  }
}
export async function keysFor(row: Entry): Promise<Secrets> {
  const { area, key } = vault(row)
  const item = (await area.get(key))[key] as { binding: string; keys: Secrets } | undefined
  if (!item) return {}
  try {
    return item.binding === binding(row) ? item.keys : {}
  } catch {
    return {}
  } // A draft may not have a workspace subdomain yet.
}

// Serialize edits from separate options tabs. Never move old credentials to a
// different destination; a saved revision points to its own vault entry.
export function change(edit: (s: Settings) => void, entry?: { row: Entry; keys: Secrets }) {
  return navigator.locks.request('read-aloud-settings', async () => {
    const settings = await load()
    const before = [...settings.engines, ...settings.texts]
    edit(settings)
    const after = new Set([...settings.engines, ...settings.texts].map((saved) => vault(saved).key))
    const next = entry && vault(entry.row)
    if (entry && next)
      await next.area.set({ [next.key]: { binding: binding(entry.row), keys: entry.keys } })
    try {
      await chrome.storage.local.set({ settings })
    } catch (e) {
      if (next) await next.area.remove(next.key)
      throw e
    }
    for (const row of before) {
      const old = vault(row)
      if (after.has(old.key)) continue
      await old.area.remove(old.key)
    }
    return settings
  })
}
export const patch = (values: Partial<Settings>) => change((s) => Object.assign(s, values))
function position(list: Entry[], row: Entry) {
  const i = list.findIndex((t) => t.id === row.id)
  assert((list[i]?.revision ?? 0) === row.revision, '连接已更改，请刷新设置页')
  return i
}
export function verifyText(row: TextProfile, verified: boolean) {
  return change((s) => {
    const index = position(s.texts, row)
    s.texts[index].verified = verified
    if (!verified && s.textId === row.id) s.textId = s.texts.find((t) => t.verified)?.id ?? ''
  })
}
export function save(row: Entry, keys: Secrets) {
  const next = { ...row, revision: row.revision + 1 }
  return change(
    (s) => {
      if ('provider' in next) {
        const idx = position(s.engines, row)
        s.engines[idx < 0 ? s.engines.length : idx] = next
        s.engineId = row.id
        if (s.draft?.id === row.id) delete s.draft
      } else {
        const idx = position(s.texts, row)
        s.texts[idx < 0 ? s.texts.length : idx] = next
        if (next.verified) s.textId = next.id
        else if (s.textId === next.id) s.textId = s.texts.find((t) => t.verified)?.id ?? ''
      }
    },
    { row: next, keys },
  )
}
export function removeEntry(row: Entry) {
  return change((s) => {
    if ('provider' in row) {
      s.engines.splice(position(s.engines, row), 1)
      if (s.engineId === row.id) s.engineId = 'system'
      if (s.draft?.id === row.id) delete s.draft
    } else {
      s.texts.splice(position(s.texts, row), 1)
      if (s.textId === row.id) s.textId = s.texts.find((t) => t.verified)?.id ?? ''
    }
  })
}
