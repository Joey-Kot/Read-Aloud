import { uuid, assert } from '../../infra/common'
import { keysFor, removeEntry, save } from '../../infra/storage'
import { compatible } from '../../voice/provider'
import type { Basic, Engine, Secrets, SystemVoice } from '../../voice/types'
import { onLanguage, placeholder, t } from './i18n'
import { icon } from './icons'
import {
  area,
  btn,
  check,
  enter,
  field,
  keyField,
  makeInput,
  node,
  notice,
  numberOf,
  numeric,
  perform,
  section,
  select,
  state,
  textarea,
  toolbar,
  update,
} from './ui'
import { authorizeVoice, preview } from './preview'

function use() {
  state.go('engines')
  notice('已保存并选用')
}

function system(layout: HTMLElement, signal: AbortSignal) {
  const current = state.config.system
  const card = section('系统语音', '', 'brand')
  const voice = select([['', '自动匹配网页语言']], current.voice, 'system-voice')
  let firstLoad = true
  async function voices() {
    const list = await chrome.tts.getVoices()
    const old = firstLoad ? current.voice : voice.value
    firstLoad = false
    if (signal.aborted) return
    voice.length = 1
    for (const v of list)
      if (v.voiceName) {
        const label = v.voiceName + (v.lang ? ' · ' + v.lang : '')
        voice.add(new Option(label, v.voiceName))
      }
    if (old && !list.some((v) => v.voiceName === old)) voice.add(new Option(old, old))
    voice.value = old
  }
  void perform(voices)
  chrome.tts.onVoicesChanged?.addListener(voices)
  signal.addEventListener('abort', () => chrome.tts.onVoicesChanged?.removeListener(voices))
  card.append(field('默认音色', voice))
  const fields: Record<string, HTMLInputElement> = {}
  for (const [key, name, min, max] of [
    ['rate', '语速', 0.1, 4],
    ['pitch', '音调', 0, 2],
    ['volume', '音量', 0, 1],
  ] as const) {
    const number = (fields[key] = numeric('system-' + key, current[key], min, max, 0.1))
    const range = makeInput('', 'range-' + key, 'range')
    Object.assign(range, { min: number.min, max: number.max, step: number.step, value: number.value })
    function sync() {
      range.style.setProperty('--progress', (100 * (range.valueAsNumber - min)) / (max - min) + '%')
    }
    range.oninput = () => {
      number.value = range.value
      sync()
    }
    number.oninput = () => {
      range.value = number.value
      sync()
    }
    sync()
    const pair = node('div', 'pair')
    pair.append(range, number)
    onLanguage(number, () => number.setAttribute('aria-label', t(name)))
    card.append(field(name, pair))
  }
  function read(): SystemVoice {
    return {
      voice: voice.value,
      rate: numberOf(fields.rate),
      pitch: numberOf(fields.pitch),
      volume: numberOf(fields.volume),
    }
  }
  const actions = toolbar(
    btn(
      '保存并选用',
      async () => {
        await update({ system: read(), engineId: 'system' })
        use()
      },
      'accent',
      'save-system',
      'check',
    ),
  )
  actions.classList.add('form-actions')
  card.append(actions)
  const sample = preview(read)
  card.oninput = sample.invalidate
  layout.append(card, sample.box)
}

function basic(layout: HTMLElement, row: Engine | undefined, keys: Secrets, signal: AbortSignal) {
  const config: Basic = row?.basic ?? {
    base_url: 'https://api.openai.com/v1',
    model: '',
    voice: '',
    speed: 1,
    response_format: 'mp3',
  }
  const id = row?.id ?? uuid()
  const card = section('连接设置', '', 'sliders')
  const name = makeInput(row?.provider.name ?? 'OpenAI TTS', 'engine-name')
  const base = makeInput(config.base_url, 'engine-url', 'url')
  const token = keyField('', 'API Key', 'engine-key')
  const key = token.querySelector('input')!
  let retained = keys.api_key || ''
  const hint = () => placeholder(key, retained ? '已保存，留空沿用' : '本地免鉴权服务可留空')
  hint()
  base.oninput = () => {
    if (retained || key.value) {
      retained = key.value = ''
      hint()
      notice('认证目标已变化，请重新输入凭据。')
    }
  }
  const remember = check('在本机记住凭据（非加密存储）', row?.remember ?? false, 'engine-remember')
  const model = makeInput(config.model, 'engine-model', 'text', 'gpt-4o-mini-tts')
  const voice = makeInput(config.voice, 'engine-voice', 'text', 'alloy')
  const protocol = node('div', 'readout', 'OpenAI 兼容 TTS')
  const grid = node('div', 'fields')
  grid.append(
    field('配置名称', name),
    field('协议', protocol),
    field('API 根地址', base, '', true),
    token,
    remember,
    field('模型', model),
    field('默认音色', voice),
  )
  remember.classList.add('wide')
  card.append(grid)
  const options = node('div', 'fields')
  function optional(label: string, id: string, active: boolean, input: HTMLElement) {
    const toggle = check(label, active, id)
    const checkBox = toggle.querySelector('input')!
    const box = node('div', 'field')
    const sync = () => {
      input.hidden = !checkBox.checked
    }
    checkBox.onchange = sync
    sync()
    onLanguage(input, () => input.setAttribute('aria-label', t(label)))
    box.append(toggle, input)
    options.append(box)
    return checkBox
  }
  const speed = numeric('engine-speed', config.speed ?? 1, 0.25, 4, 0.05)
  const format = select(
    ['mp3', 'wav', 'flac', 'opus', 'aac'].map((v) => [v, v]),
    config.response_format ?? 'mp3',
    'engine-format',
  )
  const instructions = textarea(config.instructions ?? '', 'engine-instructions', 2)
  const rateOn = optional('语速', 'send-speed', config.speed != null, speed)
  const formatOn = optional('音频格式', 'send-format', !!config.response_format, format)
  const guideOn = optional('朗读指令', 'send-instructions', config.instructions != null, instructions)
  options.lastElementChild!.classList.add('wide')
  card.append(options)

  function read() {
    const basic: Basic = {
      base_url: base.value.trim(),
      model: model.value.trim(),
      voice: voice.value.trim(),
    }
    if (rateOn.checked) basic.speed = numberOf(speed)
    if (formatOn.checked) basic.response_format = format.value
    if (guideOn.checked) basic.instructions = instructions.value.trim()
    const api_key = key.value.trim() || retained
    assert(
      api_key || !row || row.provider.auth?.kind !== 'bearer' || base.value !== config.base_url,
      '请填写凭据',
    )
    const provider = compatible(name.value.trim(), basic, !!api_key)
    return {
      row: {
        id,
        revision: row?.revision ?? 0,
        basic,
        values: {},
        provider,
        remember: remember.querySelector('input')!.checked,
      },
      keys: { api_key },
    }
  }
  const saveButton = btn(
    '保存并选用',
    async () => {
      const input = read()
      saveButton.disabled = true
      try {
        await authorizeVoice(input)
        if (signal.aborted) return
        state.config = await save(input.row, input.keys)
        if (!signal.aborted) use()
      } finally {
        saveButton.disabled = false
      }
    },
    'accent',
    'save-engine',
    'check',
  )
  const actions = toolbar(saveButton)
  actions.classList.add('form-actions')
  card.append(actions)
  const sample = preview(read)
  card.oninput = sample.invalidate
  layout.append(card, sample.box)
}
function custom(layout: HTMLElement, row: Engine, keys: Secrets) {
  const card = section('高级 Provider', '', 'sliders')
  card.append(
    node('strong', 'truncate', () => row.provider.name),
    node('code', '', () => row.provider.request.url),
  )
  const actions = toolbar(
    btn(
      '编辑 Provider',
      async () => {
        await update({ draft: row, advanced: true })
        state.go('advanced')
      },
      'soft',
      'edit-provider',
      'sliders',
    ),
  )
  if (state.config.engineId !== row.id)
    actions.append(
      btn(
        '设为默认引擎',
        async () => {
          await authorizeVoice({ row, keys })
          await update({ engineId: row.id })
          use()
        },
        'accent',
        'use-engine',
        'check',
      ),
    )
  card.append(actions)
  layout.append(card, preview(() => ({ row, keys })).box)
}

export async function renderEngines(id = state.config.engineId) {
  const signal = enter()
  const config = state.config
  const layout = node('div', 'engine-layout')
  const list = section('已保存的引擎', '', 'wave')
  list.classList.add('connections')
  list
    .querySelector('.heading')!
    .append(btn('新建', () => renderEngines('new'), 'soft subtle', 'new-engine', 'plus'))
  const entries = node('div', 'connection-list')
  for (const item of [undefined, ...config.engines]) {
    const key = item?.id ?? 'system'
    const button = btn('', () => renderEngines(key), 'connection')
    button.dataset.engine = key
    button.setAttribute('aria-pressed', String(id === key))
    button.append(
      icon(item ? 'wave' : 'brand'),
      node('span', 'truncate', () => item?.provider.name ?? t('系统语音')),
      node('small', 'truncate', () =>
        item ? new URL(item.provider.request.url).host : t('浏览器内置'),
      ),
    )
    if (key === config.engineId) button.append(node('small', 'in-use', '默认'))
    entries.append(button)
  }
  list.append(entries, node('p', 'hint how', '新建 OpenAI 兼容连接，或在高级语音引擎中配置其他服务。'))
  layout.append(list)
  const row = config.engines.find((e) => e.id === id)
  const keys = row ? await keysFor(row) : {}
  if (signal.aborted) return
  if (id === 'system') system(layout, signal)
  else if (row && !row.basic) custom(layout, row, keys)
  else basic(layout, row, keys, signal)
  if (row) {
    layout.children[1].querySelector('.heading')!.append(
      btn(
        '删除引擎',
        async () => {
          if (!confirm(t('删除「{0}」及其凭据？', row.provider.name))) return
          state.config = await removeEntry(row)
          if (!signal.aborted) state.go('engines')
        },
        'danger subtle',
        'delete-engine',
        'trash',
      ),
    )
  }
  area().replaceChildren(layout)
}
