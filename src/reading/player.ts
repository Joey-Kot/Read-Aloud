import { Problem } from '../infra/common'
import type { SystemVoice } from '../voice/types'
import type { Player } from './playback'

export function audioPlayer(blob: Blob, ended: () => void, failed: (e: unknown) => void): Player {
  const url = URL.createObjectURL(blob)
  const audio = new Audio(url)
  const error = new Problem('无法播放音频，请检查格式或更换引擎')
  audio.onended = ended
  audio.onerror = () => failed(error)
  return {
    async play() {
      try {
        await audio.play()
      } catch (e) {
        throw e instanceof Error && e.name === 'NotAllowedError'
          ? new Problem('请点击播放以开始朗读')
          : error
      }
    },
    pause() {
      audio.pause()
    },
    dispose() {
      audio.onended = audio.onerror = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(url)
    },
  }
}

export function systemPlayer(
  text: string,
  settings: SystemVoice,
  lang: string,
  ended: () => void,
  failed: (e: unknown) => void,
): Player {
  let active = false
  const error = new Problem('系统语音不可用，请在设置中选择其他音色或语音引擎')
  return {
    async play() {
      if (active) {
        chrome.tts.resume()
        return
      }
      active = true
      const { voice, rate, volume, pitch } = settings
      const options: chrome.tts.TtsOptions = {
        rate,
        volume,
        pitch,
        onEvent(event) {
          if (!active) return
          if (event.type === 'end') {
            active = false
            ended()
          } else if (['interrupted', 'cancelled', 'error'].includes(event.type)) {
            active = false
            failed(error)
          }
        },
      }
      if (voice) options.voiceName = voice
      else if (/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(lang)) options.lang = lang
      chrome.tts.speak(text, options, () => {
        if (chrome.runtime.lastError && active) {
          active = false
          failed(error)
        }
      })
    },
    pause() {
      if (active) chrome.tts.pause()
    },
    dispose() {
      if (!active) return
      active = false
      chrome.tts.stop()
    },
  }
}
