import { assert, Problem } from '../../infra/common'
import { systemPlayer } from '../../reading/player'
import type { Player } from '../../reading/playback'
import { DownloadPermission, synthesize } from '../../voice/execute'
import { aliases, parameters, targets } from '../../voice/provider'
import type { Engine, Secrets, SystemVoice } from '../../voice/types'
import { onLanguage, setText, t } from './i18n'
import {
  btn,
  errorText,
  field,
  grant,
  node,
  section,
  setButton,
  state,
  textarea,
  toolbar,
  view,
} from './ui'

export interface VoiceConfig {
  row: Engine
  keys: Secrets
}

export async function authorizeVoice({ row, keys }: VoiceConfig) {
  const provider = row.provider
  for (const alias of aliases(provider)) assert(keys[alias]?.trim(), '请填写凭据：' + alias)
  const values = parameters(provider, row.values)
  await grant(...targets(provider, values))
}

export function preview(read: () => VoiceConfig | SystemVoice, activate?: HTMLButtonElement) {
  const box = section(activate ? '试听草稿' : '引擎试听', '', 'headphones')
  const sample = textarea('', 'engine-sample', 4)
  const text = '清晨，第一缕阳光穿过树叶，落在窗边的书页上。'
  let typed = false
  sample.oninput = () => {
    typed = true
  }
  onLanguage(sample, () => {
    if (!typed) sample.value = t(text)
  })
  const output = node('div', 'test-out')
  output.setAttribute('role', 'status')
  const audio = node('audio')
  audio.controls = true
  audio.hidden = true
  const button = btn('生成试听', () => (task ? invalidate() : run()), 'soft', 'listen-engine', 'wave')
  const actions = toolbar(button)
  if (activate) {
    activate.disabled = true
    actions.append(activate)
  }
  box.append(field('试听文本', sample), actions, audio, output)
  let player: Player | undefined
  let task: AbortController | undefined
  let url = ''
  function stop() {
    task?.abort()
    task = undefined
    player?.dispose()
    player = undefined
    setButton(button, '生成试听', 'wave')
  }
  function invalidate() {
    stop()
    if (activate) activate.disabled = true
    if (url) {
      audio.oncanplay = audio.onerror = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      audio.hidden = true
      URL.revokeObjectURL(url)
      url = ''
    }
    output.className = 'test-out'
    output.replaceChildren()
  }
  view().addEventListener('abort', invalidate, { once: true })
  async function run() {
    invalidate()
    const ctrl = (task = new AbortController())
    function failure(e: unknown) {
      if (ctrl !== task) return
      stop()
      output.className = 'test-out error'
      setText(output, () => errorText(e))
      if (e instanceof DownloadPermission)
        output.append(
          btn(
            () => t('授权下载：{0}', e.origin),
            async () => {
              await grant(e.origin)
              await run()
            },
            'subtle',
          ),
        )
    }
    try {
      const input = read()
      const text = sample.value.trim()
      assert(text, '请填写试听文本')
      setButton(button, '停止试听', 'stop')
      if (!('row' in input)) {
        player = systemPlayer(text, input, document.documentElement.lang, stop, failure)
        await player.play()
        return
      }
      await authorizeVoice(input)
      ctrl.signal.throwIfAborted()
      setText(output, '正在准备…')
      const blob = await synthesize(input.row, input.keys, text, state.config.network, ctrl.signal)
      ctrl.signal.throwIfAborted()
      audio.onerror = () => failure(new Problem('无法播放音频，请检查格式或更换引擎'))
      audio.oncanplay = () => {
        if (ctrl !== task) return
        stop()
        if (activate) activate.disabled = false
        output.replaceChildren()
        audio.hidden = false
        void audio.play().catch(() => {})
      }
      audio.src = url = URL.createObjectURL(blob)
    } catch (e) {
      failure(e)
    }
  }
  return { box, invalidate }
}
