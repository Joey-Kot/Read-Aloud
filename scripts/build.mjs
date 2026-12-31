import { build } from 'esbuild'
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises'
import { deflateSync, crc32 } from 'node:zlib'
import { join } from 'node:path'
import { archiveFiles, assets, entries, iconSizes } from './files.mjs'
const ext = 'src/extension/'
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const manifest = JSON.parse(await readFile(ext + 'manifest.json', 'utf8'))
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
if ([manifest.version, lock.version, lock.packages[''].version].some((v) => v !== pkg.version))
  throw new Error('Manifest, package and lockfile versions must match')
if (pkg.license !== 'GPL-3.0-or-later' || lock.packages[''].license !== pkg.license)
  throw new Error('Package and lockfile must declare GPL-3.0-or-later')
await mkdir('dist/icons', { recursive: true })
await build({
  entryPoints: entries,
  plugins: [
    {
      name: 'protocol-source',
      setup(builder) {
        builder.onLoad({ filter: /types\.ts$/ }, async (args) => {
          if (args.suffix === '?raw')
            return { contents: await readFile(args.path, 'utf8'), loader: 'text' }
        })
      },
    },
  ],
  bundle: true,
  outdir: 'dist',
  platform: 'browser',
  format: 'iife',
  charset: 'utf8',
  target: 'chrome116',
  legalComments: 'none',
  minify: false,
})
for (const [to, source] of Object.entries(assets)) await copyFile(source, join('dist', to))
function u32(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(name, data) {
  const out = Buffer.concat([Buffer.from(name), data])
  return Buffer.concat([u32(data.length), out, u32(crc32(out))])
}
// Supersampled speaker on the same green tile as the settings UI. No external artwork.
function icon(n) {
  const image = Buffer.alloc((4 * n + 1) * n)
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let alpha = 0,
        r = 0,
        g = 0,
        b = 0
      for (let a = 0; a < 4; a++)
        for (let t = 0; t < 4; t++) {
          const x = (i + (a + 0.5) / 4) / n,
            y = (j + (t + 0.5) / 4) / n
          const rect = (cx, cy, w, h, k) =>
            Math.hypot(
              Math.max(0, Math.abs(x - cx) - w / 2 + k),
              Math.max(0, Math.abs(y - cy) - h / 2 + k),
            ) <= k
          if (!rect(0.5, 0.5, 0.97, 0.97, 0.26)) continue
          const radius = Math.hypot(x - 0.46, y - 0.5)
          const light =
            rect(0.27, 0.5, 0.2, 0.24, 0.035) ||
            (x > 0.3 && x < 0.51 && Math.abs(y - 0.5) < 0.109 + 0.88 * (x - 0.3)) ||
            (x > 0.46 + Math.abs(y - 0.5) * 1.04 &&
              (Math.abs(radius - 0.226) < 0.04 || Math.abs(radius - 0.383) < 0.04))
          alpha++
          r += light ? 249 : 28 + 13 * x
          g += light ? 255 : 88 + 47 * x
          b += light ? 255 : 76 + 31 * x
        }
      const pos = j * (4 * n + 1) + i * 4 + 1
      if (alpha) image.set([r / alpha, g / alpha, b / alpha, (255 * alpha) / 16], pos)
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.concat([u32(n), u32(n), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(image)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
for (const n of iconSizes) await writeFile('dist/icons/' + n + '.png', icon(n))
for (const name of [
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  manifest.background.service_worker,
  manifest.options_page,
]) {
  if (!archiveFiles.includes(name)) throw new Error('Manifest references unpackaged file: ' + name)
}
for (const name of archiveFiles) {
  const data = await readFile('dist/' + name)
  if (!data.length) throw new Error('Empty: ' + name)
  if (name.endsWith('.html'))
    for (const [, link] of String(data).matchAll(/(?:href|src)="([^"]+)"/g))
      if (!archiveFiles.includes(link)) throw new Error(name + ' references unpackaged file: ' + link)
}
console.log('Read Aloud ' + pkg.version + ' → dist/')
