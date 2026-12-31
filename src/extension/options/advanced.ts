import { assert, uuid } from '../../infra/common'
import { keysFor, save } from '../../infra/storage'
import { checkText, completion } from '../../text-api/client'
import { generate } from '../../text-api/generate'
import { parseProvider } from '../../voice/provider'
import type { Engine, Provider } from '../../voice/types'
import { setText, t } from './i18n'
import { configuration } from './parameters'
import { preview } from './preview'
import { connectionName } from './text-form'
import {
  area,
  btn,
  check,
  enter,
  errorText,
  field,
  grant,
  node,
  notice,
  parse,
  perform,
  section,
  select,
  setButton,
  state,
  textarea,
  toolbar,
  update,
  view,
} from './ui'

let documentation = '',
  requirements = ''
function draft(provider: Provider): Engine {
  return { id: uuid(), revision: 0, remember: false, values: {}, provider }
}

function generator() {
  const box = section('Provider 生成器', '', 'sparkle')
  const profiles = state.config.texts.filter((row) => row.verified)
  const choices = select(
    profiles.length
      ? profiles.map((row) => [row.id, () => connectionName(row) + ' · ' + row.model])
      : [['', '暂无通过测试的连接']],
    profiles.find((row) => row.id === state.config.textId)?.id ?? profiles[0]?.id ?? '',
    'generator-api',
  )
  choices.disabled = !profiles.length
  const band = node('div', 'generator-connection')
  band.append(
    field('生成器使用的文本 API', choices),
    btn(
      profiles.length ? '管理文本 API' : '配置文本 API',
      () => state.go('text'),
      'soft',
      '',
      'sliders',
    ),
  )
  const source = textarea(
    documentation,
    'material',
    9,
    '粘贴请求地址、鉴权方式、参数和响应示例，不要填写真实密钥。',
  )
  const request = textarea(requirements, 'requirement', 3, '例如：使用流式接口，开放音色和语速。')
  const result = node('div', 'test-out')
  result.id = 'generation-result'
  result.setAttribute('role', 'status')
  let active: AbortController | undefined
  const run = btn(
    '生成 Provider',
    async () => {
      if (active) {
        cancel()
        return
      }
      const profile = profiles.find((item) => item.id === choices.value)
      assert(profile, '请先配置文本 API')
      assert(documentation.trim(), '请填写厂商资料')
      const ctrl = (active = new AbortController())
      setButton(run, '取消生成', 'close')
      result.className = 'test-out'
      setText(result, '正在准备…')
      try {
        await grant(checkText(profile))
        const keys = await keysFor(profile)
        let calls = 0
        const outcome = await generate(
          documentation,
          requirements,
          state.config.language,
          (system, user) => {
            ctrl.signal.throwIfAborted()
            setText(result, ++calls === 1 ? '正在生成…' : '正在修复格式…')
            return completion(profile, keys, system, user, ctrl.signal, state.config.network)
          },
        )
        ctrl.signal.throwIfAborted()
        if (outcome.status !== 'ready') {
          result.className = 'test-out error'
          setText(
            result,
            () =>
              t(outcome.status === 'unsupported' ? '当前缺少所需能力' : '请补充资料') +
              ' · ' +
              outcome.detail,
          )
          return
        }
        await update({ draft: draft(outcome.provider), textId: profile.id })
        if (ctrl === active) {
          await renderAdvanced()
          notice('草稿已保存，请核对工作流地址并试听。')
        }
      } catch (e) {
        if (active === ctrl) {
          result.className = 'test-out error'
          setText(result, () => errorText(e))
        }
      } finally {
        if (active === ctrl) reset()
      }
    },
    'accent',
    'generate',
    'sparkle',
  )
  run.disabled = !profiles.length
  function reset() {
    active = undefined
    setButton(run, '生成 Provider', 'sparkle')
  }
  function cancel() {
    active?.abort()
    reset()
    result.replaceChildren()
  }
  source.oninput = () => {
    documentation = source.value
    cancel()
  }
  request.oninput = () => {
    requirements = request.value
    cancel()
  }
  choices.onchange = cancel
  view().addEventListener('abort', cancel, { once: true })
  box.append(
    band,
    field('厂商资料', source),
    field('目标接口与需求', request),
    node('p', 'hint', '资料和需求会发送到所选文本 API。格式错误时最多自动修复一次。'),
    toolbar(run),
    result,
  )
  return box
}

const example: Provider = {
  schema_version: 1,
  name: 'Custom TTS',
  transport: 'http',
  auth: { kind: 'bearer', credential_ref: 'api_key' },
  options: { voice: { type: 'text', required: true, label: 'Voice' } },
  request: {
    method: 'POST',
    url: 'https://example.com/tts',
    body: { kind: 'json', value: { text: { $input: 'segment_text' }, voice: { $option: 'voice' } } },
  },
  response: { audio: { decode: 'raw' } },
}
export async function renderAdvanced() {
  const signal = enter()
  const config = state.config
  const top = section('高级模式', '使用文本 API 生成工作流，或手动导入 Provider JSON。', 'sliders')
  const enabled = check('启用', config.advanced, 'advanced-mode')
  top.querySelector('.heading')!.append(enabled)
  const panels = node('div', 'generator-layout')
  const toggle = enabled.querySelector('input')!
  function sync() {
    panels.inert = !toggle.checked
    panels.classList.toggle('disabled', !toggle.checked)
  }
  sync()
  toggle.onchange = () =>
    void perform(async () => {
      toggle.disabled = true
      try {
        await update({ advanced: toggle.checked })
        if (!signal.aborted) await renderAdvanced()
      } finally {
        toggle.checked = state.config.advanced
        toggle.disabled = false
        sync()
      }
    })
  const row = config.draft
  const right = node('div', 'stack')
  const workflow = section('Provider 草稿', '', 'code')
  const tabs = node('div', 'toolbar')
  const json = textarea(
    row ? JSON.stringify(row.provider, null, 2) : '',
    'workflow',
    13,
    JSON.stringify(example, null, 2),
  )
  const editor = node('div', 'stack')
  const apply = btn(
    '校验并保存草稿',
    async () => {
      const provider = parseProvider(parse(json.value, 'Provider'))
      const next = row ? { ...row, provider, values: {} } : draft(provider)
      await update({ draft: next })
      if (signal.aborted) return
      await renderAdvanced()
      notice('草稿已保存，请核对工作流地址并试听。')
    },
    'soft',
    'apply-workflow',
    'check',
  )
  editor.append(field('工作流 JSON', json), toolbar(apply))
  const content = node('div', 'stack')
  const formTab = btn('配置表单', () => switchTab(false), 'subtle', 'draft-form', 'sliders')
  const codeTab = btn('工作流 JSON', () => switchTab(true), 'subtle', 'draft-json', 'code')
  function switchTab(showCode: boolean) {
    editor.hidden = !showCode
    content.hidden = showCode
    codeTab.classList.toggle('accent', showCode)
    formTab.classList.toggle('accent', !showCode)
  }
  tabs.append(formTab, codeTab)
  formTab.disabled = !row
  json.oninput = () => {
    formTab.disabled = true
  }
  workflow.append(tabs, editor, content)
  right.append(workflow)
  if (row) {
    workflow.querySelector('.heading')!.append(
      btn(
        '删除草稿',
        async () => {
          if (!confirm(t('删除草稿？'))) return
          await update({ draft: undefined })
          if (!signal.aborted) await renderAdvanced()
        },
        'danger subtle',
        'delete-draft',
        'trash',
      ),
    )
    const keys = row.revision ? await keysFor(row) : {}
    if (signal.aborted) return
    const { form, read } = configuration(row, keys)
    const activate = btn(
      '保存并启用',
      async () => {
        const config = read()
        activate.disabled = true
        try {
          state.config = await save(config.row, config.keys)
          if (!signal.aborted) {
            state.go('engines')
            notice('已保存并选用')
          }
        } finally {
          activate.disabled = false
        }
      },
      'accent',
      'activate',
      'check',
    )
    const sample = preview(read, activate)
    form.addEventListener('input', sample.invalidate)
    json.addEventListener('input', sample.invalidate)
    content.append(
      node('strong', 'truncate', () => row.provider.name + ' · ' + row.provider.transport),
      form,
      sample.box,
    )
  }
  switchTab(!row)
  panels.append(generator(), right)
  area().replaceChildren(top, panels)
}
