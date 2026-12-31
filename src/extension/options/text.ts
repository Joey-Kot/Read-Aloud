import { state, area, node, section, btn, setButton, notice, grant, errorText } from './ui'
import { icon } from './icons'
import { keysFor, save as persist, removeEntry, verifyText } from '../../infra/storage'
import { textProfile, probeText, textRequest } from '../../text-api/client'
import { setText, t, type Label } from './i18n'
import { textEditor, connectionName } from './text-form'

let active: AbortController | undefined
let seq = 0
export function leaveText() {
  seq++
  active?.abort()
  active = undefined
}

export async function renderText(
  p = state.config.texts.find((t) => t.id === state.config.textId) ??
    state.config.texts[0] ??
    textProfile(),
) {
  leaveText()
  const n = seq
  const savedKeys = p.revision ? await keysFor(p) : {}
  if (n !== seq) return
  const c = state.config
  const layout = node('div', 'text-layout')
  const panel = section('文本连接', '', 'code')
  panel.classList.add('connections')
  panel
    .querySelector('.heading')!
    .append(btn('新建', () => renderText(textProfile()), 'soft subtle', 'new-text', 'plus'))
  const list = node('div', 'connection-list')
  function showList() {
    list.replaceChildren()
    for (const t of state.config.texts) {
      const item = btn('', () => renderText(t), 'connection')
      item.dataset.text = t.id
      item.setAttribute('aria-pressed', String(t.id === p.id))
      const title = node('span', '', () => connectionName(t))
      const model = node('small', '', () => t.model)
      model.dataset.tooltip = t.model
      item.append(icon('code'), title, model)
      if (state.config.textId === t.id) item.append(node('small', 'in-use', '使用中'))
      else if (t.verified === false) item.append(node('small', 'error', '待验证'))
      list.append(item)
    }
    if (!list.childElementCount) list.append(node('p', 'muted', '还没有文本 API 连接。'))
  }
  showList()
  panel.append(list, node('p', 'hint how', '仅用于生成或修复 Provider。网页正文不会发送到文本 API。'))
  const box = section(p.revision ? '编辑文本连接' : '配置文本连接')
  box.classList.add('text-editor')
  const output = node('div', 'test-out')
  output.setAttribute('role', 'status')
  output.id = 'text-result'
  const bar = node('div', 'toolbar form-actions')
  let dirty = false
  let passed = false
  const test = btn('测试连接', () => (active ? reset() : run(false)), 'soft', 'test-text', 'link')
  const save = btn('保存并选用', () => run(true), 'accent', 'save-text', 'check')
  const editor = textEditor(p, savedKeys, () => {
    dirty = true
    passed = false
    reset()
  })
  function reset() {
    active?.abort()
    active = undefined
    setButton(test, '测试连接', 'link')
    test.disabled = save.disabled = false
    output.className = 'test-out'
    output.replaceChildren()
  }
  function status(message: Label, level = '') {
    output.className = 'test-out ' + level
    setText(output, message)
  }
  async function run(saving: boolean) {
    const ctrl = (active = new AbortController())
    save.disabled = true
    setButton(test, '取消测试', 'close')
    try {
      const { row, tokens } = editor.snapshot()
      const { url } = textRequest(row, tokens, '', '')
      await grant(url)
      ctrl.signal.throwIfAborted()
      let failure: (() => string) | undefined
      if (!saving || !passed) {
        passed = false
        status('正在验证认证、模型和 JSON 输出…')
        const start = performance.now()
        try {
          await probeText(row, tokens, ctrl.signal, c.network)
          ctrl.signal.throwIfAborted()
          passed = true
          const elapsed = Math.round(performance.now() - start)
          status(() => t('连接测试通过') + ' · ' + elapsed + ' ms', 'good')
        } catch (e) {
          ctrl.signal.throwIfAborted()
          failure = () => errorText(e)
          status(failure, 'error')
        }
      }
      if (!saving) {
        const persisted = state.config.texts.find((t) => t.id === p.id && t.revision === p.revision)
        if (!dirty && persisted && persisted.verified !== passed) {
          state.config = await verifyText(p, passed)
          if (ctrl === active) showList()
        }
        return
      }
      test.disabled = true
      const saved = (state.config = await persist({ ...row, verified: passed }, tokens))
      if (ctrl !== active) return
      await renderText(saved.texts.find((item) => item.id === row.id))
      if (state.page !== 'text') return
      const reason = failure
      notice(
        reason ? () => t('已保存，未选用。测试失败：{0}', reason()) : '连接测试通过，已保存并选用',
        !!reason,
      )
    } catch (e) {
      if (ctrl === active) status(() => errorText(e), 'error')
    } finally {
      if (ctrl === active) {
        active = undefined
        test.disabled = save.disabled = false
        setButton(test, '测试连接', 'link')
      }
    }
  }
  bar.append(test, save)
  if (p.revision)
    bar.append(
      node('span', 'spacer'),
      btn(
        '删除连接',
        async () => {
          const alternative =
            c.textId === p.id && c.texts.some((t) => t.id !== p.id && t.verified !== false)
          if (
            !confirm(
              t('删除「{0}」及其凭据？', connectionName(p)) +
                (alternative ? ' ' + t('删除后将选用其他可用连接。') : ''),
            )
          )
            return
          reset()
          state.config = await removeEntry(p)
          if (n === seq) await renderText()
        },
        'danger',
        'delete-text',
        'trash',
      ),
    )
  box.append(
    editor.grid,
    node('p', 'hint', '测试会发送一条短请求。保存时若尚未通过测试，将自动测试一次。'),
    bar,
    output,
  )
  layout.append(panel, box)
  area().replaceChildren(layout)
}
