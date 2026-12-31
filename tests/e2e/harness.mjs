import { chromium } from 'playwright-core'
import { mkdtemp, readFile, writeFile, mkdir, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import assert from 'node:assert/strict'
import { archiveFiles, archiveName } from '../../scripts/files.mjs'

async function unpack(dest) {
  const pkg = JSON.parse(await readFile('package.json'))
  const name = archiveName(pkg.version)
  const zip = await readFile('artifacts/' + name)
  const digest = createHash('sha256').update(zip).digest('hex')
  assert.equal(await readFile('artifacts/' + name + '.sha256', 'utf8'), digest + '  ' + name + '\n')
  const files = unzipSync(zip)
  assert.deepEqual(Object.keys(files).sort(), [...archiveFiles].sort())
  for (const [file, data] of Object.entries(files)) {
    assert.deepEqual(Buffer.from(data), await readFile('dist/' + file))
    const path = join(dest, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }
  console.log('Verified release archive and SHA-256:', name)
}

export async function browserTest(run, grant = false) {
  const dir = await mkdtemp(join(tmpdir(), 'read-aloud-'))
  const ext = join(dir, 'extension')
  if (process.argv.includes('--release')) await unpack(ext)
  else await cp('dist', ext, { recursive: true })
  const original = JSON.parse(await readFile(join(ext, 'manifest.json')))
  assert.equal(original.host_permissions, undefined)
  assert(!original.action.default_popup)
  if (grant) {
    // Local test services only. The unmodified build is exercised separately.
    original.host_permissions = ['http://127.0.0.1/*', 'ws://127.0.0.1/*']
    await writeFile(join(ext, 'manifest.json'), JSON.stringify(original))
  }
  const ctx = await chromium.launchPersistentContext(join(dir, 'user'), {
    channel: 'chromium',
    headless: !process.env.HEADED,
    executablePath: process.env.CHROME_PATH || undefined,
    viewport: null,
    locale: 'en-US',
    args: [
      '--enable-unsafe-extension-debugging',
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
    ],
  })
  try {
    ctx.setDefaultTimeout(6000)
    const errors = []
    ctx.on('weberror', (e) => {
      errors.push(e.error().message)
      console.log('Page error', e.error().message)
    })
    const page = ctx.pages()[0]
    const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
    const id = new URL(worker.url()).hostname
    const cdp = await ctx.browser().newBrowserCDPSession()
    const url = 'chrome-extension://' + id + '/'
    const options = await ctx.newPage()
    await options.setViewportSize({ width: 1430, height: 820 })
    await options.goto(url + 'options.html')
    await options.waitForSelector('#new-engine')
    async function clickIcon() {
      await page.bringToFront()
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
      const target = targetInfos.find((t) => t.url === page.url())
      const old = ctx.pages().find((p) => p.url().startsWith(url + 'reader.html'))
      const oldURL = old?.url()
      const next = old ? old.waitForURL((u) => u.href !== oldURL) : ctx.waitForEvent('page')
      await cdp.send('Extensions.triggerAction', { id, targetId: target.targetId })
      const viewer = (await next) ?? old
      await viewer.waitForSelector('.paragraph, #error:not([hidden])')
      return viewer
    }
    await run({ page, ctx, options, clickIcon, worker })
    assert.deepEqual(errors, [])
  } catch (err) {
    for (const p of ctx.pages().filter((p) => p.url().startsWith('chrome-extension:')))
      console.log(p.url(), await p.locator('#error,.test-out,#notice').allTextContents())
    throw err
  } finally {
    await ctx.close()
  }
}
