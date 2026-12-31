import { themes, load } from '../../infra/storage'
import { icon, type Icon } from './icons'
import { languages, isLanguage } from '../../infra/language'
import { onLanguage, setLanguage, setText, t } from './i18n'
import { app, area, btn, node, state, perform, $, select, update, enter } from './ui'
import { renderEngines } from './engines'
import { bindTooltips, setTooltip } from '../tooltip'
import { renderRules, renderSegmentation, renderNetwork } from './preferences'
import { leaveText, renderText } from './text'
import { renderAdvanced } from './advanced'

const menu: [string, string, Icon, () => unknown][] = [
  ['engines', '语音引擎', 'wave', renderEngines],
  ['advanced', '高级语音引擎', 'sliders', renderAdvanced],
  ['text', '文本 API', 'code', renderText],
  ['rules', '匹配规则', 'rules', renderRules],
  ['segmentation', '分段合并', 'layers', renderSegmentation],
  ['network', '网络', 'wifi', renderNetwork],
]

function themeControl() {
  const prefersDark = matchMedia('(prefers-color-scheme: dark)')
  const names = { system: '跟随系统', light: '浅色', dark: '深色' }
  let theme = state.config.theme
  const control = btn(
    '',
    async () => {
      theme = themes[(themes.indexOf(theme) + 1) % themes.length]
      render()
      const next = theme
      try {
        await update({ theme })
      } catch (err) {
        if (theme === next) {
          theme = state.config.theme
          render()
        }
        throw err
      }
    },
    'theme',
    'theme',
  )
  function render() {
    const root = document.documentElement
    root.dataset.theme = theme
    root.classList.toggle('dark', theme === 'system' ? prefersDark.matches : theme === 'dark')
    setTooltip(control, t(names[theme]) + ' · ' + t('切换主题'), 'aria-label')
    control.replaceChildren(icon(theme))
  }
  prefersDark.addEventListener('change', render)
  onLanguage(control, render)
  return control
}
async function start() {
  state.config = await load()
  setLanguage(state.config.language)
  app.innerHTML = `<header class="topbar">
    <div class="topline">
      <div class="brand"><span class="brand-mark"></span>Read Aloud</div>
      <div class="engine-status"><span id="current"></span></div>
      <div class="header-controls"><label class="language"><span class="field-title sr-only"></span></label></div>
    </div>
  </header>
  <main class="workspace">
    <h1></h1>
    <div class="settings-layout">
      <nav class="settings-tabs"></nav>
      <div id="body"></div>
    </div>
  </main>`
  $('.brand-mark').append(icon('brand'))
  setTooltip($('.brand'), 'Read Aloud · v' + chrome.runtime.getManifest().version)
  $('.engine-status').prepend(icon('wave'))
  $('.language').prepend(icon('globe'))
  $('.header-controls').append(themeControl())
  const language = select(Object.entries(languages), state.config.language, 'language')
  setText($('.language span'), '界面语言')
  $('.language').append(language)
  language.onchange = () =>
    void perform(async () => {
      const next = language.value
      if (!isLanguage(next)) return
      setLanguage(next)
      try {
        await update({ language: next })
      } catch (err) {
        if (language.value === next) {
          language.value = state.config.language
          setLanguage(state.config.language)
        }
        throw err
      }
    })
  const nav = $('nav')
  onLanguage(nav, () => nav.setAttribute('aria-label', t('设置')))
  for (const [key, title, glyph] of menu) {
    const b = btn(
      '',
      () => {
        if (state.page !== key) state.go(key)
      },
      'nav',
      'nav-' + key,
    )
    b.append(icon(glyph), node('span', '', title))
    nav.append(b)
  }
  state.go = (key) => {
    leaveText()
    $('#notice').hidden = true
    enter()
    history.replaceState(null, '', '#' + key)
    const item = menu.find((m) => m[0] === key)!
    state.page = key
    area().dataset.page = key
    for (const [id] of menu) $('#nav-' + id).setAttribute('aria-current', String(id === key))
    setText($('h1'), item[1])
    const chosen = state.config.engines.find((e) => e.id === state.config.engineId)
    setText($('#current'), () => chosen?.provider.name || t('系统语音'))
    $('#current').className = 'active truncate'
    area().replaceChildren()
    window.scrollTo({ top: 0, behavior: 'instant' })
    void perform(() => item[3]())
  }
  window.addEventListener('pagehide', () => {
    leaveText()
    enter()
  })
  bindTooltips(document.body)
  state.go(menu.find((m) => m[0] === location.hash.slice(1))?.[0] ?? 'engines')
}
void perform(start)
