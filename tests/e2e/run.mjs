import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { browserTest } from './harness.mjs'
import { local, story } from './server.mjs'

const lab = await local()
async function until(predicate) {
  for (let i = 0; i < 120; i++) {
    if (predicate()) return
    await wait(50)
  }
  assert.fail('Timed out: ' + predicate)
}
async function shot(page, name) {
  if (!process.env.READ_ALOUD_SHOTS) return
  await page.locator('#notice').waitFor({ state: 'hidden' })
  await page.mouse.move(0, 0)
  await page.screenshot({ path: process.env.READ_ALOUD_SHOTS + '/' + name + '.png' })
}
async function rules(p) {
  await p.click('#nav-rules')
  await p.fill('#rule-pattern', '127.0.0.1/*')
  await p.fill('#rule-selectors', 'main > p:not(.ghost, [hidden])\n:is(h1, h2, h3)\nmain > p:last-child')
  await p.click('#save-rule')
  await p.waitForSelector('.rule-row')
}

// Extraction and playback checks below need each fixture paragraph to be addressable.
async function keepSeparateParagraphs(p) {
  await p.click('#nav-segmentation')
  assert(await p.isChecked('#merge_enabled'))
  assert.equal(await p.inputValue('#short_chars'), '100')
  assert.equal(await p.inputValue('#max_chars'), '300')
  await p.uncheck('#merge_enabled')
  await p.click('#save')
  await p.waitForFunction(
    async () =>
      (await chrome.storage.local.get('settings')).settings?.segmentation?.merge_enabled === false,
  )
}

async function original({ options: p, page, clickIcon }) {
  assert.deepEqual(await p.locator('nav button').allTextContents(), [
    'Voice engines',
    'Advanced voice engines',
    'Text API',
    'Matching Rules',
    'Segmentation',
    'Network',
  ])
  assert.deepEqual(await p.evaluate(async () => (await chrome.permissions.getAll()).origins), [])
  await page.goto(lab.base)
  const view = await clickIcon()
  assert.deepEqual(await view.locator('.paragraph').allTextContents(), [
    ['目录 首页', ...story, '版权', '关于', 'Shadow', '注释'].join('\n'),
  ])
  await p.bringToFront()
  await keepSeparateParagraphs(p)
  await p.click('#nav-rules')
  assert.deepEqual(await p.locator('.rules-layout .field-title').allTextContents(), [
    'URL pattern',
    'Include Tags',
    'Exclude Tags',
  ])
  await p.click('#save-rule')
  await p.waitForSelector('#rule-selectors[aria-invalid=true]')
  await p.fill('#rule-selectors', 'main\nh1[')
  await p.click('#save-rule')
  await p.waitForSelector('#rule-selectors[aria-invalid=true]')
  await p.fill('#rule-selectors', 'main')
  await p.fill('#rule-exclude-selectors', 'nav\naside[')
  await p.click('#save-rule')
  await p.waitForSelector('#rule-exclude-selectors[aria-invalid=true]')
  assert.equal(await p.locator('.rule-row').count(), 0)
  await p.fill('#rule-exclude-selectors', '')
  await rules(p)
  await p.selectOption('#language', 'zh')
  await p.waitForSelector('html[lang=zh-CN]')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('settings')).settings?.language === 'zh',
  )
  assert.equal(await clickIcon(), view)
  assert.deepEqual(await view.locator('.paragraph').allTextContents(), story)
  async function exclude(value) {
    await p.fill('#rule-exclude-selectors', value)
    await p.click('#save-rule')
    await p.waitForFunction(
      async (text) =>
        (await chrome.storage.local.get('settings')).settings.rules[0].excludeSelectors.join('\n') ===
        text,
      value,
    )
    await clickIcon()
    return view.locator('.paragraph').allTextContents()
  }
  // Nothing survives this rule. Full-page fallback must still skip excluded subtrees.
  assert.deepEqual(await exclude('main, nav\n.in-shadow'), ['版权', '关于', '注释'])
  assert.deepEqual(await exclude(''), story)
  await p.click('#new-rule')
  await p.fill('#rule-selectors', 'nav, nav *\n:is(\n h2,\n h3,\n [class*="shadow"]\n)')
  await p.click('#save-rule')
  await p.waitForSelector('.rule-row:nth-child(2)')
  await p.click('.rule-row:nth-child(2) .move')
  await p.waitForFunction(
    async () =>
      (await chrome.storage.local.get('settings')).settings.rules[0].selectors[0] === 'nav, nav *',
  )
  await clickIcon()
  assert.deepEqual(await view.locator('.paragraph').allTextContents(), ['目录 首页', 'Shadow'])
  await p.fill('#rule-selectors', 'h1, h2, h3, main, p')
  await p.click('#save-rule')
  await p.waitForFunction(
    async () =>
      (await chrome.storage.local.get('settings')).settings.rules[0].selectors[0] ===
      'h1, h2, h3, main, p',
  )
  await clickIcon()
  assert.deepEqual(await view.locator('.paragraph').allTextContents(), [...story, 'Shadow'])
  const skipped = ':is(h1, .in-shadow)\nmain > p:last-child, [data-label="a,b"]'
  assert.deepEqual(await exclude(skipped), story.slice(1, -1))
  await p.reload()
  assert.equal(await p.inputValue('#rule-exclude-selectors'), skipped)
  // Exclude even explicitly included children, then try the next rule independently.
  assert.deepEqual(await exclude('main, .in-shadow'), story)
  await p.uncheck('#rule-enabled')
  await p.click('#save-rule')
  await p.waitForFunction(
    async () => !(await chrome.storage.local.get('settings')).settings.rules[0].enabled,
  )
  await p.click('#nav-segmentation')
  await p.fill('#max_chars', '12')
  await p.click('#save')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('settings')).settings.segmentation.max_chars === 12,
  )
  await clickIcon()
  const chunks = await view.locator('.paragraph').allTextContents()
  assert.equal(chunks.join(''), story.join(''))
  assert(chunks.every((s) => [...s].length <= 12))
  await p.click('#reset')
  assert(await p.isChecked('#merge_enabled'))
  assert.equal(await p.inputValue('#short_chars'), '100')
  assert.equal(await p.inputValue('#max_chars'), '300')
  await p.click('#theme')
  await p.click('#theme')
  await p.waitForSelector('html.dark')
  await view.waitForSelector('html.dark')
  await p.setViewportSize({ width: 375, height: 800 })
  for (const name of ['rules', 'engines', 'text', 'advanced', 'segmentation', 'network']) {
    await p.click('#nav-' + name)
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name)
  }
  await page.goto(lab.base + '/empty')
  await clickIcon()
  assert.match(await view.innerText('#error'), /没有可朗读/)
  assert.equal(lab.requests.length, 0)
  console.log(
    'Original build: toolbar, visibility, CSS rules, nested matches, segmentation, dark/mobile, empty page',
  )
}

async function reader({ options: p, page, clickIcon, ctx }) {
  await page.goto(lab.base)
  await keepSeparateParagraphs(p)
  await p.click('#nav-network')
  for (const [id, n] of [
    ['prefetch', '1'],
    ['concurrency', '1'],
    ['request_interval_ms', '300'],
  ])
    assert.equal(await p.inputValue('#' + id), n)
  await p.selectOption('#language', 'zh')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('settings')).settings?.language === 'zh',
  )
  await shot(p, 'network')
  await p.click('#nav-rules')
  await p.fill('#rule-selectors', 'h1, main, p')
  await p.fill('#rule-exclude-selectors', 'nav, footer\n.ad, .comments')
  await p.click('#save-rule')
  await p.waitForSelector('.rule-row')
  await shot(p, 'rules')
  await p.click('#nav-engines')
  await p.click('#new-engine')
  await p.fill('#engine-name', 'Studio TTS')
  await p.fill('#engine-url', lab.base + '/v1')
  await p.fill('#engine-model', 'model')
  await p.fill('#engine-voice', 'alloy')
  await p.fill('#engine-key', 'test-token')
  await p.selectOption('#engine-format', 'wav')
  await p.click('#save-engine')
  await p.waitForSelector('#current:has-text("Studio TTS")')
  assert.equal(await p.inputValue('#engine-key'), '')
  assert(!JSON.stringify(await p.evaluate(() => chrome.storage.local.get())).includes('test-token'))
  await shot(p, 'engines')
  const view = await clickIcon()
  const playing = () => view.waitForSelector('body[data-phase=playing]')
  await playing()
  assert.deepEqual(await view.locator('.paragraph').allTextContents(), story)
  const requests = lab.requests
  await until(() => requests.length >= 2)
  await wait(400)
  assert.deepEqual(
    requests.map((r) => r.body.input),
    story.slice(0, 2),
  )
  assert(requests[1].time - requests[0].time >= 265)
  assert.equal(requests[0].auth, 'Bearer test-token')
  assert.equal(requests[0].url, '/v1/audio/speech')
  assert.equal(requests[0].body.voice, 'alloy')
  await view.click('#toggle')
  assert.equal(await view.getAttribute('body', 'data-phase'), 'paused')
  await view.click('#toggle')
  await playing()
  await view.click('#next')
  await playing()
  await until(() => requests.length === 3)
  assert.equal(requests[2].body.input, story[2])
  assert.equal(await view.innerText('.paragraph[aria-current]'), story[1])
  await view.mouse.move(3, 3)
  await shot(view, 'reading')
  await view.click('#previous')
  await playing()
  assert.equal(await view.innerText('.paragraph[aria-current]'), story[0])
  await view.locator('.paragraph').nth(-2).click()
  await view.waitForSelector('.paragraph:last-child[aria-current=true]')
  await playing()
  assert(await view.isDisabled('#next'))
  await view.click('#stop')
  assert.equal(await view.getAttribute('body', 'data-phase'), 'stopped')
  assert.equal(await view.locator('[aria-current]').count(), 0)
  console.log(
    'Reader: live WAV decoding, default lookahead, global interval, pause/resume, next, previous, seek, automatic advance, stop',
  )

  await p.click('#nav-network')
  await p.fill('#prefetch', '0')
  await p.fill('#request_interval_ms', '0')
  await p.click('#save')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('settings')).settings.network.prefetch === 0,
  )
  const n = requests.length
  lab.delay(550)
  await clickIcon()
  await until(() => requests.length === n + 1)
  await view.click('#toggle')
  await wait(700)
  assert.equal(await view.getAttribute('body', 'data-phase'), 'paused')
  assert.equal(requests.length, n + 1)
  await view.click('#next')
  await until(() => requests.length === n + 2)
  const cancelled = view.waitForEvent('requestfailed', (r) => r.url().endsWith('/audio/speech'))
  await view.click('#stop')
  assert.match((await cancelled).failure().errorText, /ABORTED/)
  await wait(600)
  assert.equal(await view.getAttribute('body', 'data-phase'), 'stopped')
  assert.equal(requests.length, n + 2)
  lab.delay(0)
  await view.close()

  await p.fill('#prefetch', '3')
  await p.fill('#concurrency', '2')
  await p.click('#save')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('settings')).settings.network.prefetch === 3,
  )
  const first = requests.length
  lab.delay(500)
  const batch = await clickIcon()
  await until(() => requests.length >= first + 2)
  await wait(180)
  assert.equal(requests.length, first + 2)
  await until(() => requests.length === first + 4)
  await wait(700)
  assert.deepEqual(
    requests
      .slice(first)
      .map((r) => r.body.input)
      .sort(),
    story.slice(0, 4).sort(),
  )
  await batch.close()
  lab.delay(0)
  await p.fill('#prefetch', '0')
  await p.click('#save')
  await p.waitForFunction(
    async () => (await chrome.storage.local.get('settings')).settings.network.prefetch === 0,
  )
  console.log('Configurable prefetch + concurrency caps')
  await p.click('#nav-text')
  await p.fill('#text-url', lab.base)
  await p.fill('#text-model', 'local')
  await p.fill('#key', 'text-only')
  await p.click('#save-text')
  await p.waitForSelector('.connection-list .in-use')
  await p.click('#nav-advanced')
  await p.check('#advanced-mode')
  await p.waitForSelector('.generator-layout:not([inert])')
  await p.fill('#material', 'POST /events, JSON input, SSE. Authorization: Bearer not-a-real-secret')
  await p.click('#generate')
  await p.waitForSelector('#credential-key')
  assert.equal(lab.texts.length, 2)
  assert(!JSON.stringify(lab.texts).includes('not-a-real-secret'))
  assert(!JSON.stringify(lab.texts).includes(story[0]))
  assert(await p.isDisabled('#activate'))
  await p.fill('#credential-key', 'secret-sse')
  await p.click('#listen-engine')
  await p.waitForSelector('#activate:enabled')
  assert.equal(requests.at(-1).auth, 'secret-sse')
  assert.equal(requests.at(-1).body.voice, 'echo')
  await p.click('#activate')
  await p.waitForSelector('#current:has-text("Stream voice")')
  const again = await clickIcon()
  await again.waitForSelector('body[data-phase=playing]')
  await again.close()
  await p.click('#nav-advanced')
  await p.fill(
    '#workflow',
    JSON.stringify({
      schema_version: 1,
      name: 'Socket',
      transport: 'websocket',
      auth: { kind: 'bearer', credential_ref: 'token' },
      request: { url: lab.base.replace('http:', 'ws:') + '/voice', method: 'GET' },
      session: {
        binary_audio: true,
        ready: { pointer: '/state', equals: 'ready' },
        input: [{ text: { $input: 'segment_text' } }],
      },
      response: {
        audio: { decode: 'raw', format: 'wav' },
        complete: { pointer: '/state', equals: 'end' },
      },
    }),
  )
  await p.click('#apply-workflow')
  await p.fill('#credential-token', 'ws-token')
  await p.click('#listen-engine')
  await p.waitForSelector('#activate:enabled')
  assert.equal(lab.sockets[0].auth, 'Bearer ws-token')
  assert.equal(lab.sockets[0].input.text, await p.inputValue('#engine-sample'))
  await wait(200)
  assert.deepEqual(await p.evaluate(() => chrome.declarativeNetRequest.getSessionRules()), [])
  assert.equal(ctx.pages().length, 2)
  console.log(
    'On-demand playback, abort, Text API, generated Provider, SSE preview, activation and authenticated WebSocket',
  )
}
try {
  await browserTest(original)
  await browserTest(reader, true)
} finally {
  lab.close()
}
