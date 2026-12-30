import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = process.argv[2]
const source = 'desktop/resources/icon-source/'
const master = readFileSync('web/icon.svg', 'utf8')
const mark = readFileSync(source + 'mark.svg', 'utf8').match(/<path id="mark"[^>]* d="([^"]+)"/)?.[1]
if (!mark) throw Error('Missing path "mark" in ' + source + 'mark.svg')
writeFileSync('desktop/src/renderer/src/components/murcott-identity/mark.ts',
  `// Generated from desktop/resources/icon-source/mark.svg by generate.sh beside it.\nexport const MURCOTT_SILHOUETTE =\n  '${mark}'\n`)
writeFileSync('desktop/resources/logo.svg',
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 4 120 120"><path fill="#ffffff" fill-rule="evenodd" d="${mark}"/></svg>\n`)

// At 16 px the pupils only muddy the eyes.
const small = readFileSync(source + 'icon-small.svg', 'utf8')
const plain = small.replace(/<g id="pupils">.*?<\/g>\n/s, '')
if (plain === small) throw Error('Missing group "pupils" in ' + source + 'icon-small.svg')
writeFileSync(join(out, 'icon-32.svg'), small)
writeFileSync(join(out, 'icon-16.svg'), plain)

// Icon Composer adds the tile, its shadow and its edge: hand it the picture alone, to the corners.
const picture = master
  .replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"')
  .replace(/<use href="#tile" y="11".*\n/, '')
  .replace(' clip-path="url(#inTile)"', '')
  .replace('<use href="#tile" fill="url(#sky)"/>', '<rect x="100" y="100" width="824" height="824" fill="url(#sky)"/>')
  .replace(/<use href="#tile" fill="none".*\n/, '')
if (/href="#tile" (y|fill)/.test(picture)) throw Error('web/icon.svg changed: update how the tile is taken off.')
writeFileSync(join(out, 'picture.svg'), picture)

const palette = ['#43246e', '#28144a', '#150a2b', '#ff9a3f', '#f5603f', '#c03a9a', '#5a2bb0', '#ffd978', '#ffa03f', '#ff6a3d',
  '#ffe08a', '#ff8a3c', '#ff4f8b', '#8a5cff']
const colors = {
  blue: ['#175089', '#0e2c5c', '#081633', '#7fd6ff', '#3297f2', '#3a5cd6', '#2b3bb0', '#ecfcff', '#9ae0ff', '#4aa8ff',
    '#e6fbff', '#63c8ff', '#4f86ff', '#8a7cff'],
  watercolor: ['#a48be6', '#8c7cd6', '#6f63bd', '#ffd3b0', '#ffb3bd', '#e0a8e8', '#b0a0ff', '#fff6d6', '#ffe0b8', '#ffc0b0',
    '#fff3c8', '#ffd0a8', '#ffabce', '#c4b5ff']
}
for (const color of palette) if (!master.includes(color)) throw Error('Not in web/icon.svg: ' + color)
for (const [name, shades] of Object.entries(colors)) {
  const tinted = master.replace(/#[0-9a-f]{6}/g, (color) => shades[palette.indexOf(color)] ?? color)
  writeFileSync(join(out, name + '.svg'), tinted)
}
