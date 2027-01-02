import { assert, Problem, explain } from '../../infra/common'
import { keysFor, load, type Settings } from '../../infra/storage'
import { extract } from '../../reading/extract'
import { matches } from '../../reading/rules'
import { segments } from '../../reading/segments'
import { Playback, type Phase } from '../../reading/playback'
import { audioPlayer, systemPlayer } from '../../reading/player'
import { capacity } from '../../voice/render'
import { synthesize } from '../../voice/execute'
import { icon, type Icon } from '../options/icons'
import { translator } from '../locale'
import { bindTooltips, setTooltip } from '../tooltip'

const { t, diagnostic, setLocale } = translator()
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const panel = $('#paragraphs')
const progress = $<HTMLProgressElement>('progress')
const error = $('#error')
let session: Playback<string | Blob> | undefined
let current: HTMLElement | undefined
let lastIssue: unknown
let manualScrollUntil = 0
panel.addEventListener(
  'wheel',
  () => {
    manualScrollUntil = performance.now() + 3000
  },
  { passive: true },
)
panel.addEventListener(
  'touchmove',
  () => {
    manualScrollUntil = performance.now() + 3000
  },
  { passive: true },
)
const labels = {
  loading: '正在准备…',
  playing: '正在朗读',
  paused: '已暂停',
  stopped: '已终止',
  ended: '朗读完毕',
  error: '朗读失败',
}

function control(id: string, glyph: Icon, label: string, action: () => void) {
  const button = $<HTMLButtonElement>('#' + id)
  button.onclick = action
  setTooltip(button, t(label), 'aria-label')
  button.replaceChildren(icon(glyph))
  if (id !== 'settings') {
    const span = document.createElement('span')
    span.textContent = t(label)
    button.append(span)
  }
  return button
}
function display(i: number, phase: Phase, issue?: unknown) {
  lastIssue = issue
  const count = panel.childElementCount
  const active = count > 0 && phase !== 'stopped' && phase !== 'ended'
  const position = phase === 'stopped' || !count ? 0 : i + 1
  document.body.dataset.phase = phase
  $('#status').textContent = t(labels[phase])
  $('#count').textContent = count ? position + ' / ' + count : ''
  progress.max = count || 1
  progress.value = position
  error.hidden = !issue
  error.textContent = issue ? diagnostic(issue instanceof Problem ? issue.message : explain(issue)) : ''
  const next = active ? (panel.children[i] as HTMLElement) : undefined
  if (next !== current) {
    current?.removeAttribute('aria-current')
    current = next
    current?.setAttribute('aria-current', 'true')
    if (current && performance.now() >= manualScrollUntil) {
      current.scrollIntoView({
        block: current.offsetHeight >= panel.clientHeight ? 'start' : 'center',
        behavior: 'instant',
      })
    } else if (phase === 'stopped') panel.scrollTop = 0
  }
  const pause = phase === 'playing' || phase === 'loading'
  control('previous', 'previous', '上一段', () => jump(i - 1)).disabled = !count || i === 0
  control(
    'toggle',
    pause ? 'pause' : 'play',
    pause ? '暂停' : phase === 'paused' ? '继续' : '播放',
    () => session?.toggle(),
  ).disabled = !count
  control('next', 'next', '下一段', () => jump(i + 1)).disabled = i + 1 >= count
  control('stop', 'stop', '终止', () => session?.stop()).disabled = !active
}

function jump(i: number) {
  manualScrollUntil = 0
  session?.seek(i)
}
async function source() {
  const { launch } = (await chrome.storage.session.get('launch')) as {
    launch?: { tabId: number; url?: string; ticket: string }
  }
  assert(launch?.ticket === location.search.slice(1), '请在需要朗读的网页点击扩展图标')
  await chrome.storage.session.remove('launch')
  assert(launch.url && /^(https?|file):/.test(launch.url), '此页面不允许扩展读取')
  return { url: launch.url, tabId: launch.tabId }
}

async function start() {
  const settings = await load()
  setLocale(settings.language)
  document.documentElement.lang = settings.language
  const prefers = matchMedia('(prefers-color-scheme: dark)')
  const theme = () =>
    document.documentElement.classList.toggle(
      'dark',
      settings.theme === 'dark' || (settings.theme === 'system' && prefers.matches),
    )
  theme()
  prefers.addEventListener('change', theme)
  $('.brand-mark').append(icon('brand'))
  control('settings', 'sliders', '设置', () => void chrome.runtime.openOptionsPage())
  bindTooltips(document.body)
  display(0, 'loading')
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return
    const next = changes.settings.newValue as Settings | undefined
    if (!next) return
    settings.theme = next.theme
    theme()
    if (next.language === settings.language) return
    settings.language = next.language
    setLocale(next.language)
    document.documentElement.lang = next.language
    control('settings', 'sliders', '设置', () => void chrome.runtime.openOptionsPage())
    if (settings.engineId === 'system' && !settings.system.voice) $('#voice').textContent = t('系统语音')
    display(session?.index ?? 0, session?.status ?? (lastIssue ? 'error' : 'loading'), lastIssue)
  })
  const { url, tabId } = await source()
  const rules = settings.rules
    .filter((r) => r.enabled && matches(r.pattern, new URL(url)))
    .map(({ selectors, excludeSelectors }) => ({
      include: selectors.join(', '),
      exclude: excludeSelectors.join(', '),
    }))
  const results = await chrome.scripting
    .executeScript({
      target: { tabId },
      func: extract,
      args: [rules, url],
    })
    .catch(() => {
      throw new Problem('此页面不允许扩展读取')
    })
  const data = results[0]?.result
  assert(data, '页面已变化，请重新点击扩展图标')
  $('h1').textContent = data.title || new URL(url).hostname || 'Read Aloud'
  document.title = $('h1').textContent + ' · Read Aloud'
  assert(data.paragraphs.length, '页面没有可朗读的文本')
  const row = settings.engines.find((r) => r.id === settings.engineId)
  $('#voice').textContent = row?.provider.name || settings.system.voice || t('系统语音')
  const items = segments(
    data.paragraphs,
    settings.segmentation,
    row ? capacity(row) : (s) => s.length <= 32768,
  )
  const keys = row ? await keysFor(row) : {}
  const net = settings.network
  session = new Playback<string | Blob>(
    items.length,
    row ? net.prefetch : 0,
    row && net.concurrency_enabled ? Math.min(row.provider.concurrency ?? Infinity, net.concurrency) : 1,
    {
      display,
      async request(index, signal) {
        return row ? synthesize(row, keys, items[index], net, signal) : items[index]
      },
      create(item, end, fail) {
        return typeof item === 'string'
          ? systemPlayer(item, settings.system, data.lang, end, fail)
          : audioPlayer(item, end, fail)
      },
    },
  )
  const fragment = document.createDocumentFragment()
  for (const [i, item] of items.entries()) {
    const el = document.createElement('button')
    el.className = 'paragraph'
    el.dir = 'auto'
    el.textContent = item
    el.onclick = () => jump(i)
    fragment.append(el)
  }
  panel.append(fragment)
  window.addEventListener('pagehide', () => session?.stop(), { once: true })
  session.seek(0)
}
void start().catch((e) => display(0, 'error', e))
