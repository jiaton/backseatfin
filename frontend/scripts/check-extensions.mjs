// Builds the app and the player with the example extension (BSF_EXTENSIONS, docs/extensions.md)
// from a folder outside the project, and checks that it's in there, styled, and that the
// player still loads no React. Nothing is kept.
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { build } from 'vite'

const root = path.resolve(import.meta.dirname, '..')
const dir = mkdtempSync(path.join(tmpdir(), 'bsf-extension-'))
cpSync(path.join(root, 'src/extensions/example'), dir, { recursive: true })
// A class nothing else uses: styled only if the extension's folder is scanned (in two parts,
// because Tailwind reads this file too).
const MARK = 'min-h-[' + '4321px]'
appendFileSync(path.join(dir, 'strings.ts'), `\nexport const mark = '${MARK}'\n`)
process.env.BSF_EXTENSIONS = path.join(dir, 'index.ts')

let output
try {
  const result = await build({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn', build: { write: false } })
  output = [result].flat().flatMap((r) => r.output)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const chunks = output.filter((f) => f.type === 'chunk')
/** The modules an entry loads at start (its static imports). */
function atStart(name) {
  const seen = new Set()
  const todo = [chunks.find((c) => c.isEntry && c.name === name).fileName]
  for (const file of todo) if (!seen.has(file)) (seen.add(file), todo.push(...chunks.find((c) => c.fileName === file).imports))
  return chunks.filter((c) => seen.has(c.fileName)).flatMap((c) => Object.keys(c.modules))
}
const problems = []
for (const file of ['home-screen.tsx', 'settings-card.tsx', 'player-source.ts'])
  if (!chunks.some((c) => Object.keys(c.modules).includes(path.join(dir, file)))) problems.push(`${file} is not in the build`)
for (const entry of ['main', 'play'])
  if (!atStart(entry).includes(path.join(dir, 'index.ts'))) problems.push(`${entry} doesn't load the extension`)
if (atStart('play').some((m) => /node_modules\/react(-dom)?\//.test(m))) problems.push('the player loads React')
if (!output.some((f) => f.fileName.endsWith('.css') && String(f.source).includes('4321px'))) problems.push("the extension's classes have no styles")
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log('extension build: ok')
