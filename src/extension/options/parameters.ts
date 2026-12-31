import { assert } from '../../infra/common'
import {
  activeOption,
  aliases,
  equal,
  parameters,
  requests,
  targets,
  voiceBinding,
} from '../../voice/provider'
import type { Option, Engine, Secrets, Values } from '../../voice/types'
import { placeholder, t } from './i18n'
import { check, field, keyField, makeInput, node, notice, parse, select, textarea } from './ui'

function control(key: string, option: Option, value: unknown) {
  const id = 'option-' + key
  const label = () => option.label + (option.required ? ' *' : '')
  if (option.type === 'boolean') {
    const input = makeInput('', id, 'checkbox')
    input.checked = value === true
    return { el: field(label, input), get: () => input.checked }
  }
  if (option.type === 'select' || option.type === 'multi_select') {
    const choices = option.choices!
    const list = select(
      choices.map((v, i) => [String(i), () => (typeof v === 'string' ? v : JSON.stringify(v))]),
      '',
      id,
    )
    if (option.type === 'select') {
      list.add(new globalThis.Option('—', ''), 0)
      const index = choices.findIndex((v) => equal(v, value))
      list.value = index < 0 ? '' : String(index)
      return {
        el: field(label, list),
        get: () => (list.value === '' ? undefined : choices[Number(list.value)]),
      }
    }
    list.multiple = true
    for (const item of list.options)
      item.selected = Array.isArray(value) && value.some((v) => equal(v, choices[Number(item.value)]))
    return {
      el: field(label, list),
      get: () => Array.from(list.selectedOptions, (o) => choices[Number(o.value)]),
    }
  }
  if (option.type === 'array' || option.type === 'object') {
    const input = textarea(value == null ? '' : JSON.stringify(value, null, 2), id, 3)
    return {
      el: field(label, input, '', true),
      get: () => (input.value.trim() ? parse(input.value, option.label) : undefined),
    }
  }
  const numeric = option.type !== 'text'
  const input = makeInput(value == null ? '' : String(value), id, numeric ? 'number' : 'text')
  if (numeric) {
    input.step = option.type === 'integer' ? '1' : 'any'
    if (option.min != null) input.min = String(option.min)
    if (option.max != null) input.max = String(option.max)
  }
  return {
    el: field(label, input),
    get: () => (numeric ? (input.value ? input.valueAsNumber : undefined) : input.value),
  }
}

export function configuration(draft: Engine, saved: Secrets) {
  const p = draft.provider
  const form = node('div', 'fields')
  const destination = node('div', 'text-preview wide')
  const controls = Object.entries(p.options ?? {}).map(([key, o]) => ({
    key,
    o,
    ...control(key, o, draft.values[key] ?? o.default),
  }))
  form.append(destination, ...controls.map((c) => c.el))
  const secretFields = aliases(p).map((key) => {
    const item = keyField('', () => t('凭据 · {0}', key), 'credential-' + key, '')
    const input = item.querySelector('input')!
    form.append(item)
    return { key, input }
  })
  const remember = check('在本机记住凭据（非加密存储）', draft.remember, 'draft-remember')
  remember.classList.add('wide')
  if (secretFields.length) form.append(remember)

  function values(strict: boolean) {
    const result: Values = {}
    // Resolve dependencies before parsing hidden JSON controls.
    for (const c of controls.filter((c) => !c.o.when)) {
      try {
        result[c.key] = c.get()
      } catch (e) {
        if (strict) throw e
      }
    }
    for (const c of controls.filter((c) => c.o.when)) {
      c.el.hidden = !activeOption(c.o, result)
      if (!c.el.hidden) result[c.key] = c.get()
    }
    return result
  }
  let retained = saved
  function hints() {
    for (const { key, input } of secretFields)
      placeholder(input, retained[key] ? '已保存，留空沿用' : () => t('输入凭据 · {0}', key))
  }
  let scope = ''
  function refresh() {
    let next = ''
    let paths = requests(p).map((r) => r.url)
    try {
      const row = { ...draft, values: values(false) }
      paths = targets(p, row.values)
      next = voiceBinding(row)
    } catch {
      /* Incomplete option or workspace label. */
    }
    destination.replaceChildren(
      node('span', 'hint', '工作流地址'),
      ...[...new Set(paths)].map((url) => node('code', '', () => url)),
    )
    if (
      scope !== next &&
      scope &&
      (Object.keys(retained).length || secretFields.some(({ input }) => input.value))
    ) {
      retained = {}
      for (const { input } of secretFields) input.value = ''
      notice('认证目标已变化，请重新输入凭据。')
    }
    hints()
    scope = next
  }
  refresh()
  form.oninput = refresh
  function read() {
    const row = {
      ...draft,
      values: parameters(p, values(true)),
      remember: remember.querySelector('input')!.checked,
    }
    assert(voiceBinding(row) === scope, '认证目标已变化，请重新输入凭据。')
    const keys = Object.fromEntries(
      secretFields.map(({ key, input }) => [key, input.value.trim() || retained[key] || '']),
    )
    return { row, keys }
  }
  return { form, read }
}
