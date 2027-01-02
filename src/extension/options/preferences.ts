import { Problem, uuid } from '../../infra/common'
import { networkDefaults } from '../../infra/network'
import { segmentationDefaults } from '../../reading/segments'
import type { Rule } from '../../reading/rules'
import { setTooltip } from '../tooltip'
import { onLanguage, t } from './i18n'
import { icon } from './icons'
import {
  area,
  btn,
  check,
  field,
  makeInput,
  node,
  notice,
  numberOf,
  numeric,
  section,
  state,
  textarea,
  toolbar,
  update,
} from './ui'

function selectorInput(values: string[], id: string, example: string) {
  const input = textarea(values.join('\n'), id, 3, example)
  input.className = 'code'
  input.oninput = () => input.removeAttribute('aria-invalid')
  return input
}

function readSelectors(input: HTMLTextAreaElement) {
  // Let the CSS parser handle lists, including commas inside :is() and attributes.
  const selectors: string[] = []
  const probe = document.createDocumentFragment()
  let pending = ''
  const lines = input.value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  for (const [i, line] of lines.entries()) {
    pending = pending ? pending + '\n' + line : line
    // Forgiving pseudo-classes such as :is() can parse successfully even
    // before their closing parenthesis. Keep explicitly wrapped lists together.
    const next = lines[i + 1]
    if (next && (line.endsWith('(') || line.endsWith(',') || next.startsWith(')'))) continue
    try {
      probe.querySelector(pending)
    } catch {
      // An unfinished selector can continue on the next line.
      continue
    }
    selectors.push(pending)
    pending = ''
  }
  if (pending || (input.required && !selectors.length)) {
    input.setAttribute('aria-invalid', 'true')
    input.focus()
    throw new Problem(pending ? 'CSS 选择器无效' : '请至少填写一个 CSS 选择器')
  }
  return selectors
}

export function renderRules() {
  const list = section(
    '提取顺序',
    '使用第一条能提取可见文本的规则。否则朗读全页，仍跳过排除项。',
    'layers',
  )
  const layout = node('div', 'rules-layout')
  const entries = node('div', 'rule-list')
  let editing = ''
  function add() {
    edit({ id: uuid(), enabled: true, pattern: '', selectors: [], excludeSelectors: [] })
  }
  list.querySelector('.heading')!.append(btn('新建', add, 'soft subtle', 'new-rule', 'plus'))
  list.append(entries)
  layout.append(list)
  area().append(layout)

  async function commit(rules: Rule[]) {
    await update({ rules })
    if (layout.isConnected) refresh()
  }
  function refresh() {
    entries.replaceChildren()
    const { rules } = state.config
    if (!rules.length) {
      const empty = node('div', 'empty')
      empty.append(icon('file'), node('strong', '', '全页可见文本'), node('p', 'muted', '尚未添加规则'))
      entries.append(empty)
    }
    rules.forEach((rule, i) => {
      const row = node('div', 'rule-row')
      const select = btn('', () => edit(rule), 'connection')
      select.setAttribute('aria-pressed', String(editing === rule.id))
      const summary = node('small', 'rule-summary')
      summary.append(node('span', 'truncate', () => `${t('包含标签')} · ${rule.selectors.join(', ')}`))
      if (rule.excludeSelectors.length)
        summary.append(
          node('span', 'truncate', () => `${t('排除标签')} · ${rule.excludeSelectors.join(', ')}`),
        )
      select.append(
        icon('rules'),
        node('span', 'truncate', () => rule.pattern || '*'),
        summary,
      )
      if (!rule.enabled) select.append(node('small', '', '已停用'))
      row.append(select)
      for (const dir of [-1, 1]) {
        const move = btn(
          '',
          () => {
            const reordered = [...rules]
            reordered.splice(i, 1)
            reordered.splice(i + dir, 0, rule)
            return commit(reordered)
          },
          'move',
        )
        move.append(icon(dir < 0 ? 'up' : 'down'))
        move.disabled = !rules[i + dir]
        onLanguage(move, () => setTooltip(move, t(dir < 0 ? '上移' : '下移'), 'aria-label'))
        row.append(move)
      }
      entries.append(row)
    })
  }
  function edit(rule: Rule) {
    editing = rule.id
    refresh()
    const existing = state.config.rules.some((r) => r.id === rule.id)
    const editor = section(existing ? '编辑规则' : '新建规则', '', 'rules')
    const pattern = makeInput(
      rule.pattern,
      'rule-pattern',
      'text',
      existing ? '*' : '*.example.com/articles/*',
    )
    const include = selectorInput(
      rule.selectors,
      'rule-selectors',
      'h1, h2, h3, main, p\narticle > :is(p, blockquote)\n[data-section*="content"]',
    )
    include.required = true
    const exclude = selectorInput(
      rule.excludeSelectors,
      'rule-exclude-selectors',
      'nav, aside, footer\n.ad, .comments',
    )
    const enabled = check('启用规则', rule.enabled, 'rule-enabled')
    editor.querySelector('.heading')!.append(enabled)
    const grid = node('div', 'fields')
    grid.append(
      field(
        '网址匹配',
        pattern,
        '填写域名、域名和路径或完整网址。* 匹配任意字符，留空适用于所有网站。',
        true,
      ),
      field('包含标签', include, '用英文逗号或换行分隔 CSS 选择器。填写 * 可选中整页。', true),
      field('排除标签', exclude, '选填。跳过匹配的元素及其所有子元素。', true),
    )
    const save = btn(
      '保存规则',
      async () => {
        const next = {
          ...rule,
          pattern: pattern.value.trim(),
          selectors: readSelectors(include),
          excludeSelectors: readSelectors(exclude),
          enabled: enabled.querySelector('input')!.checked,
        }
        const rules = [...state.config.rules]
        const index = rules.findIndex((r) => r.id === rule.id)
        rules[index < 0 ? rules.length : index] = next
        await commit(rules)
        if (editor.isConnected) {
          edit(next)
          notice('规则已保存')
        }
      },
      'accent',
      'save-rule',
      'check',
    )
    const actions = toolbar(save)
    actions.classList.add('form-actions')
    if (existing)
      actions.append(
        node('span', 'spacer'),
        btn(
          '删除规则',
          async () => {
            if (!confirm(t('删除这条规则？'))) return
            await commit(state.config.rules.filter((r) => r.id !== rule.id))
            if (editor.isConnected) openFirst()
          },
          'danger',
          'delete-rule',
          'trash',
        ),
      )
    editor.append(grid, actions)
    if (layout.childElementCount > 1) layout.lastElementChild!.replaceWith(editor)
    else layout.append(editor)
  }
  function openFirst() {
    if (state.config.rules.length) edit(state.config.rules[0])
    else add()
  }
  openFirst()
}

function option(label: string, id: string, enabled: boolean, ...fields: HTMLInputElement[]) {
  const toggle = check(label, enabled, id)
  const input = toggle.querySelector('input')!
  function sync() {
    for (const e of fields) e.disabled = !input.checked
  }
  input.onchange = sync
  sync()
  return toggle
}
function actions(save: () => Promise<void>, reset: () => void) {
  const bar = toolbar(
    btn('保存设置', save, 'accent', 'save', 'check'),
    btn('恢复默认值', reset, '', 'reset', 'refresh'),
  )
  bar.classList.add('wide')
  return bar
}

export function renderSegmentation(s = state.config.segmentation) {
  const max = section('分段最大长度', '', 'file')
  const merge = section('短分段合并', '', 'layers')
  const limit = numeric('max_chars', s.max_chars, 1, 1000000)
  const threshold = numeric('short_chars', s.short_chars, 1, 1000000)
  const maxOption = option('启用', 'max_enabled', s.max_enabled, limit)
  const shortOption = option('启用', 'merge_enabled', s.merge_enabled, threshold)
  max.querySelector('.heading')!.append(maxOption)
  merge.querySelector('.heading')!.append(shortOption)
  max.append(
    field('每段最多（字）', limit),
    node('p', 'hint', '超出上限时，优先在句号、感叹号或问号后切分。'),
    node('p', 'hint', '其次选择逗号等停顿处，同时遵守引擎的请求上限。'),
  )
  merge.append(
    field('短段阈值（字）', threshold),
    node('p', 'hint', '连续低于阈值的片段会合并，合并后仍受单段上限约束。'),
    node('p', 'hint', '关闭时，每个网页段落均可单独选择。'),
  )
  area().replaceChildren(
    max,
    merge,
    actions(
      async () => {
        const segmentation = {
          max_enabled: !limit.disabled,
          max_chars: limit.disabled ? s.max_chars : numberOf(limit),
          merge_enabled: !threshold.disabled,
          short_chars: threshold.disabled ? s.short_chars : numberOf(threshold),
        }
        await update({ segmentation })
        notice('设置已保存')
      },
      () => renderSegmentation(segmentationDefaults),
    ),
  )
}

export function renderNetwork(n = state.config.network) {
  const connections = section('连接与并发', '', 'wifi')
  const recovery = section('超时与重试', '', 'clock')
  const ahead = numeric('prefetch', n.prefetch, 0, 30)
  const concurrency = numeric('concurrency', n.concurrency, 1, 32)
  const interval = numeric('request_interval_ms', n.request_interval_ms, 0, 3600000)
  const timeout = numeric('timeout_seconds', n.timeout_seconds, 1, 86400)
  const retries = numeric('max_retries', n.max_retries, 0, 20)
  const delay = numeric('retry_delay_seconds', n.retry_delay_seconds, 0, 3600, 0.1)
  connections.append(
    field('预请求段落数', ahead, '只预请求当前段落之后的指定段数。设为 0 时按需请求。'),
    option('请求并发', 'concurrency_enabled', n.concurrency_enabled, concurrency),
    field('最大并发数', concurrency, '关闭后逐个发送。引擎设有上限时也会生效。'),
    field('请求最短间隔（毫秒）', interval, '全局相邻两次请求的发起间隔，设为 0 不限制。'),
  )
  const fields = node('div', 'fields')
  fields.append(field('最大重试次数', retries), field('初始重试延迟（秒）', delay))
  recovery.append(
    option('请求超时', 'timeout_enabled', n.timeout_enabled, timeout),
    field('超时时间（秒）', timeout),
    option('自动重试', 'retry_enabled', n.retry_enabled, retries, delay),
    fields,
    node('p', 'hint', '首次按此延迟等待，之后按指数退避增加。'),
    node('p', 'hint how', 'HTTP/2 和证书验证由浏览器管理。'),
  )
  area().replaceChildren(
    connections,
    recovery,
    actions(
      async () => {
        const network = {
          prefetch: numberOf(ahead),
          concurrency_enabled: !concurrency.disabled,
          concurrency: concurrency.disabled ? n.concurrency : numberOf(concurrency),
          request_interval_ms: numberOf(interval),
          timeout_enabled: !timeout.disabled,
          timeout_seconds: timeout.disabled ? n.timeout_seconds : numberOf(timeout),
          retry_enabled: !retries.disabled,
          max_retries: retries.disabled ? n.max_retries : numberOf(retries),
          retry_delay_seconds: delay.disabled ? n.retry_delay_seconds : numberOf(delay),
        }
        await update({ network })
        notice('设置已保存')
      },
      () => renderNetwork(networkDefaults),
    ),
  )
}
