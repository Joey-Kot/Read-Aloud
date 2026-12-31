import type { Language } from '../infra/language'
import { messages } from './messages'

export function translator() {
  const columns = { en: 0, de: 1, ja: 2, fr: 3 } as const
  let language: Language = 'en'
  function t(key: string, ...args: (string | number)[]) {
    const text =
      language === 'zh' || !Object.hasOwn(messages, key) ? key : messages[key][columns[language]]
    return args.length ? text.replace(/\{(\d+)\}/g, (_, i) => String(args[i])) : text
  }

  // Localize known diagnostics at the UI boundary, leaving protocol values intact.
  function diagnostic(message: string): string {
    if (language === 'zh' || Object.hasOwn(messages, message)) return t(message)
    if (message.includes(' · ')) return message.split(' · ').map(diagnostic).join(' · ')
    const http = message.match(/^(HTTP \d+)(，.+)$/)
    if (http) return http[1] + t(http[2])
    const split = message.indexOf('：')
    if (split > 0) {
      const key = message.slice(0, split + 1)
      if (Object.hasOwn(messages, key)) return t(key) + diagnostic(message.slice(split + 1))
      const reason = message.slice(0, split)
      if (Object.hasOwn(messages, reason)) return t(reason) + ': ' + message.slice(split + 1)
    }
    for (const prefix of ['请填写', '不能覆盖保留字段 ', '未声明参数 ', '无法解析 '])
      if (message.startsWith(prefix)) return t(prefix) + t(message.slice(prefix.length))
    for (const suffix of [' 为必填项', '不能用作路径参数', ' 缺失', ' 数值或范围无效', ' 超出允许范围'])
      if (message.endsWith(suffix)) {
        const field = message.slice(0, -suffix.length)
        return (field === '模型 (model)' ? t('模型') + ' (model)' : t(field)) + t(suffix)
      }
    return message
  }

  return {
    t,
    diagnostic,
    has: (key: string) => Object.hasOwn(messages, key),
    setLocale(next: Language) {
      language = next
    },
  }
}
