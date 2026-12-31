import { uuid } from '../infra/common'
import { bindHandshake } from './handshake'

const base = chrome.runtime.getURL('reader.html')
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
bindHandshake()

// Only a toolbar click can issue a single-use ticket. No document text is
// persisted or placed in the window URL. Reuse our own popup, not a web tab.
async function launch(tab: chrome.tabs.Tab) {
  if (tab.id == null) return
  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] })
  const reader = windows
    .flatMap((w) => w.tabs ?? [])
    .find((t) => [t.url, t.pendingUrl].some((u) => u?.startsWith(base + '?')))
  const ticket = uuid()
  await chrome.storage.session.set({ launch: { ticket, tabId: tab.id, url: tab.url } })
  const url = base + '?' + ticket
  if (reader?.id != null) {
    try {
      await chrome.tabs.update(reader.id, { url, active: true })
      await chrome.windows.update(reader.windowId, { focused: true })
      return
    } catch {
      /* A popup may close while the user clicks again. */
    }
  }
  await chrome.windows.create({ type: 'popup', url, width: 448, height: 660, focused: true })
}

chrome.action.onClicked.addListener((tab) => {
  void navigator.locks.request('read-aloud-launch', () => launch(tab))
})
