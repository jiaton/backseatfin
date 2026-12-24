// Builds the app and the player with the example extension (BSF_EXTENSIONS, docs/extensions.md)
// from a folder outside the project, and checks that it's in there, styled, on the privacy
// page, and that the player still loads no React. Nothing is kept.
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { build, resolveConfig } from 'vite'

const root = path.resolve(import.meta.dirname, '..')
const dir = mkdtempSync(path.join(tmpdir(), 'bsf-extension-'))
cpSync(path.join(root, 'src/extensions/example'), dir, { recursive: true })
// A class nothing else uses: styled only if the extension's folder is scanned (in two parts,
// because Tailwind reads this file too).
const MARK = 'min-h-[' + '4321px]'
appendFileSync(path.join(dir, 'strings.ts'), `\nexport const mark = '${MARK}'\n`)
// It reads window.location while it loads, so index.ts can't be run outside a browser.
appendFileSync(path.join(dir, 'index.ts'), `\nimport { API_PREFIX } from '@/player/net'\nexport const prefix = API_PREFIX\n`)
process.env.BSF_EXTENSIONS = path.join(dir, 'index.ts')

/** The privacy page as the build step alone makes it, and what it warns about. */
async function privacyStep() {
  const config = await resolveConfig({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' }, 'build')
  const step = config.plugins.find((p) => p.name === 'bsf-extension-privacy').transformIndexHtml.handler
  const warned = []
  const { warn } = console
  console.warn = (line) => warned.push(line)
  try {
    return { page: await step(readFileSync(path.join(root, 'privacy.html'), 'utf8'), { path: '/privacy.html' }), warned }
  } finally {
    console.warn = warn
  }
}

let output
let without
try {
  const result = await build({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn', build: { write: false } })
  output = [result].flat().flatMap((r) => r.output)
  rmSync(path.join(dir, 'privacy.ts'))
  without = await privacyStep()
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const chunks = output.filter((f) => f.type === 'chunk')
const holding = (file) => chunks.filter((c) => Object.keys(c.modules).includes(path.join(dir, file)))
const entry = (name) => chunks.find((c) => c.isEntry && c.name === name)
/** The modules these files load with their static imports; with `later`, also what they
 * and those import on demand, however deep. The extension's index.ts is where that stops:
 * its on-demand imports are the app's screens too. */
function loadedBy(files, later = false) {
  const seen = new Set()
  const index = holding('index.ts').map((c) => c.fileName)
  const todo = [...files]
  for (const file of todo) {
    if (seen.has(file)) continue
    seen.add(file)
    const c = chunks.find((x) => x.fileName === file)
    todo.push(...c.imports, ...(later && !index.includes(file) ? c.dynamicImports : []))
  }
  return chunks.filter((c) => seen.has(c.fileName)).flatMap((c) => Object.keys(c.modules))
}
const problems = []
for (const file of ['home-screen.tsx', 'settings-card.tsx', 'player-source.ts'])
  if (!holding(file).length) problems.push(`${file} is not in the build`)
for (const name of ['main', 'play'])
  if (!loadedBy([entry(name).fileName]).includes(path.join(dir, 'index.ts'))) problems.push(`${name} doesn't load the extension`)
const isReact = (m) => /node_modules\/react(-dom)?\//.test(m)
if (loadedBy([entry('play').fileName]).some(isReact)) problems.push('the player loads React')
// What the player loads later, for a video of the extension (and all that loads later still).
const source = holding('player-source.ts').map((c) => c.fileName)
if (loadedBy(source, true).some(isReact)) problems.push("the extension's player source loads React")
if (!output.some((f) => f.fileName.endsWith('.css') && String(f.source).includes('4321px'))) problems.push("the extension's classes have no styles")
// Its section on the privacy page: in the HTML itself, once in each language, and only there.
const privacy = String(output.find((f) => f.fileName === 'privacy.html').source)
if (privacy.match(/<section data-extension="example">/g)?.length !== 2) problems.push("the privacy page doesn't have the extension's section in both languages")
if (privacy.includes('<!-- extensions:')) problems.push('the privacy page still has its marks for extensions')
if (chunks.some((c) => c.code.includes('which of its videos you watched'))) problems.push("the extension's privacy text is in the JavaScript too")
if (without.page.includes('data-extension') || without.warned.length !== 1 || !without.warned[0].includes('has no privacy section'))
  problems.push('without privacy.ts the build should leave the page alone and say so once')
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log('extension build: ok')
