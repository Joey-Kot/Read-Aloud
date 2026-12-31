export const entries = {
  background: 'src/extension/background.ts',
  reader: 'src/extension/reader/index.ts',
  options: 'src/extension/options/index.ts',
}
export const assets = {
  LICENSE: 'LICENSE',
  NOTICE: 'NOTICE',
  'manifest.json': 'src/extension/manifest.json',
  'reader.html': 'src/extension/reader/index.html',
  'reader.css': 'src/extension/reader/reader.css',
  'options.html': 'src/extension/options/index.html',
  'options.css': 'src/extension/options/options.css',
}

export const iconSizes = [16, 32, 48, 128]
export const archiveFiles = [
  ...Object.keys(assets),
  ...Object.keys(entries).map((name) => name + '.js'),
  ...iconSizes.map((size) => 'icons/' + size + '.png'),
]

// Keep versioned local builds and permanent GitHub download links.
export function archiveName(version, stable = process.argv.includes('--stable-name')) {
  return stable ? 'read-aloud.zip' : 'read-aloud-' + version + '.zip'
}
