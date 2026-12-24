import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

import { privacySections as example } from '../src/extensions/example/privacy'
import { addPrivacySections } from '../src/legal/privacy-sections'

const root = join(import.meta.dirname, '..')
const dirs = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true })))

/** The two pages as the web image's start script writes them. */
function fill(env = {}, src = root) {
  const out = mkdtempSync(join(tmpdir(), 'legal-'))
  dirs.push(out)
  execFileSync('sh', [join(root, 'docker/30-legal-pages.sh')], {
    env: { PATH: process.env.PATH, LEGAL_SRC: src, LEGAL_OUT: out, ...env },
  })
  return ['privacy', 'terms'].map((page) => readFileSync(join(out, `${page}.html`), 'utf8'))
}

it('names the operator, with a link to an email or web contact', () => {
  for (const page of fill({ BSF_OPERATOR_NAME: 'Example Household', BSF_OPERATOR_CONTACT: 'owner@example.com' })) {
    expect(page.match(/<strong>Example Household<\/strong>/g)).toHaveLength(2)
    expect(page.match(/<a href="mailto:owner@example.com">owner@example.com<\/a>/g)).toHaveLength(2)
    expect(page).not.toMatch(/@@\w+@@/)
  }
  expect(fill({ BSF_OPERATOR_CONTACT: 'https://example.com/?a=1&b=2' })[0]).toContain(
    '<a href="https://example.com/?a=1&amp;b=2">https://example.com/?a=1&amp;b=2</a>',
  )
  expect(fill({ BSF_OPERATOR_CONTACT: 'javascript:alert(1)' })[0]).toContain('Contact: javascript:alert(1)<')
})

it.each([{}, { BSF_OPERATOR_NAME: '', BSF_OPERATOR_CONTACT: ' \n' }])('reads well with nothing set: %j', (env) => {
  for (const page of fill(env)) {
    expect(page).toContain('<strong>the operator of this server</strong>')
    expect(page).toContain('<strong>本服务器的运营者</strong>')
    expect(page).toContain('Contact: the same way you got access to this server<')
    expect(page).toContain('联系方式：与你获得访问权限时相同的途径<')
    expect(page).not.toMatch(/@@\w+@@/)
  }
})

it("fills in an extension's text on the privacy page too", () => {
  const src = mkdtempSync(join(tmpdir(), 'legal-src-'))
  dirs.push(src)
  writeFileSync(join(src, 'privacy.html'), addPrivacySections(readFileSync(join(root, 'privacy.html'), 'utf8'), example))
  writeFileSync(join(src, 'terms.html'), readFileSync(join(root, 'terms.html')))
  const [named] = fill({ BSF_OPERATOR_CONTACT: 'owner@example.com' }, src)
  expect(named).toContain('Questions: <a href="mailto:owner@example.com">owner@example.com</a></p>')
  expect(named).toContain('如有疑问：<a href="mailto:owner@example.com">owner@example.com</a></p>')
  expect(named).not.toMatch(/@@\w+@@/)
  expect(fill({}, src)[0]).toContain('如有疑问：与你获得访问权限时相同的途径</p>')
})

it('escapes whatever is in the settings, for HTML and for sed', () => {
  const name = `A&B | \\1 $HOME \`id\` <script>"x"</script> O'Neil`
  for (const page of fill({ BSF_OPERATOR_NAME: `${name}\nsecond line`, BSF_OPERATOR_CONTACT: 'a"onclick="x@example.com' })) {
    expect(page).toContain(
      '<strong>A&amp;B | \\1 $HOME `id` &lt;script&gt;&quot;x&quot;&lt;/script&gt; O&#39;Neil second line</strong>',
    )
    expect(page).toContain('href="mailto:a&quot;onclick=&quot;x@example.com"')
  }
})
