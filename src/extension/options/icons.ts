// Local, monochrome line icons for the settings surface. Only static paths go into SVG.
const paths = {
  brand: 'M3 9h4l6-5v16l-6-5H3ZM16.5 8a5.7 5.7 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
  previous: 'M5 5v14M19 5 8 12l11 7Z',
  next: 'M19 5v14M5 5l11 7-11 7Z',
  play: 'M6 4v16l13-8Z',
  pause: 'M6 5h3v14H6ZM15 5h3v14h-3Z',
  stop: 'M5 5h14v14H5Z',
  up: 'M5 12l7-7 7 7M12 5v14',
  down: 'M5 12l7 7 7-7M12 5v14',
  rules: 'M3 5h18M3 11h8m-8 6h5m6-6 7 4-4 1-2 4Z',
  wave: 'M3 10v4M7.5 7v10M12 3v18M16.5 6v12M21 10v4',
  sliders: 'M3 6h6m5 0h7M3 12h12m4 0h2M3 18h4m4 0h10M12 4v4M17 10v4M9 16v4',
  code: 'M8 5H4v14h4m8-14h4v14h-4m-2-11-4 8',
  wifi: 'M2 8.5a15 15 0 0 1 20 0M5.2 12a10.2 10.2 0 0 1 13.6 0M8.5 15.3a5.2 5.2 0 0 1 7 0M12 19h.01',
  globe:
    'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c5.3 1.8 5.3 16.2 0 18-5.3-1.8-5.3-16.2 0-18Z',
  system: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm4 17h6m-3-4v4',
  light:
    'M16.3 12a4.3 4.3 0 1 1-8.6 0 4.3 4.3 0 0 1 8.6 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  dark: 'M20.5 14.4A8.8 8.8 0 1 1 9.6 3.5a8 8 0 0 0 10.9 10.9Z',
  plus: 'M12 5v14M5 12h14',
  check: 'm4 12 5 5 11-11',
  close: 'M6 6l12 12M6 18 18 6',
  sparkle: 'M10 3l2.5 6.5L19 12l-6.5 2.5L10 21l-2.5-6.5L1 12l6.5-2.5ZM19 2v5m-2.5-2.5h5M20 16v4m-2-2h4',
  file: 'M5 3h9l5 5v13H5ZM14 3v5h5M9 12h6m-6 4h5',
  headphones: 'M3 16v-4a9 9 0 0 1 18 0v4M3 13h4v7H5a2 2 0 0 1-2-2ZM21 13h-4v7h2a2 2 0 0 0 2-2Z',
  link: 'M9 15l6-6m-4-2 2-2a4.24 4.24 0 0 1 6 6l-2 2m-4 4-2 2a4.24 4.24 0 0 1-6-6l2-2',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  refresh: 'M20 9a8.5 8.5 0 0 0-15-3L3 9m0-5v5h5M4 15a8.5 8.5 0 0 0 15 3l2-3m0 5v-5h-5',
  eye: 'M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  layers: 'M3 8l9-5 9 5-9 5ZM3 12l9 5 9-5M3 16l9 5 9-5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l4 2',
} as const

export type Icon = keyof typeof paths
export function icon(name: Icon) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('icon')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}
