/** What an extension adds to /privacy (docs/extensions.md). vite.config.ts writes it into
 * privacy.html at build time, so it's there without JavaScript and without a backend. */
export interface PrivacySection {
  /** The extension's name. */
  id: string
  /** The day this text last changed, YYYY-MM-DD. The page shows the latest date it has. */
  updated: string
  en: PrivacyText
  zh: PrivacyText
}

/** Plain text, never HTML: it's escaped. */
export interface PrivacyText {
  heading: string
  /** In order: a string is a paragraph, a list of strings a bulleted list. */
  body: (string | string[])[]
}

/** Where the sections go in privacy.html, once in each language's article. */
const PLACE = /^[ \t]*<!-- extensions: (en|zh) -->\r?\n/gm
/** What docker/30-legal-pages.sh fills in, in an extension's text too. */
const PLACEHOLDERS = ['@@OPERATOR_EN@@', '@@OPERATOR_ZH@@', '@@CONTACT_EN@@', '@@CONTACT_ZH@@']

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c])

const DATES = {
  en: {
    pattern: /(<p class="updated">Last updated: )(\w+ \d+, \d+)(<\/p>)/,
    format: (day: Date) => day.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' }),
  },
  zh: {
    pattern: /(<p class="updated">最后更新：)(\d+ 年 \d+ 月 \d+ 日)(<\/p>)/,
    format: (day: Date) => `${day.getUTCFullYear()} 年 ${day.getUTCMonth() + 1} 月 ${day.getUTCDate()} 日`,
  },
}

/** privacy.html with the extensions' sections in both articles, and the later of its own date
 * and theirs. With none, the page as it is, without the two marks. Throws on anything that
 * would leave the page incomplete: a build must not publish that. */
export function addPrivacySections(html: string, sections: PrivacySection[]): string {
  check(sections)
  const places = Array.from(html.matchAll(PLACE), (m) => m[1])
  if (places.join() !== 'en,zh') throw new Error(`privacy.html: expected a place for extensions in each language, found: ${places.join() || 'none'}`)
  const page = html.replace(PLACE, (_mark, lang: 'en' | 'zh') => sections.map((s) => sectionHtml(s.id, s[lang])).join(''))
  if (!sections.length) return page

  const own = DATES.en.pattern.exec(html)?.[2]
  if (!own || !DATES.zh.pattern.test(html)) throw new Error("privacy.html: can't find its dates")
  const latest = new Date(Math.max(Date.parse(`${own} UTC`), ...sections.map((s) => Date.parse(s.updated))))
  return Object.values(DATES).reduce(
    (text, { pattern, format }) => text.replace(pattern, (_all, before: string, _date, after: string) => before + format(latest) + after),
    page,
  )
}

function sectionHtml(id: string, text: PrivacyText): string {
  const blocks = text.body.map((block) =>
    typeof block === 'string'
      ? `          <p>${escapeHtml(block)}</p>\n`
      : `          <ul>\n${block.map((item) => `            <li>${escapeHtml(item)}</li>\n`).join('')}          </ul>\n`,
  )
  return `\n        <section data-extension="${escapeHtml(id)}">\n          <h2>${escapeHtml(text.heading)}</h2>\n${blocks.join('')}        </section>\n`
}

/** The app's build doesn't type-check an extension, so its sections are checked here. */
function check(sections: unknown): asserts sections is PrivacySection[] {
  if (!Array.isArray(sections)) throw new Error('privacy.ts must export privacySections, a list')
  const ids = new Set<string>()
  for (const section of sections as Partial<PrivacySection>[]) {
    const fail = (what: string) => {
      throw new Error(`privacySections, "${section?.id}": ${what}`)
    }
    if (!isText(section?.id)) return fail('needs an id')
    if (ids.has(section.id)) fail('this id is there twice')
    ids.add(section.id)
    if (!isDay(section.updated)) fail('"updated" must be a date, YYYY-MM-DD')
    for (const lang of ['en', 'zh'] as const) {
      const { heading, body } = section[lang] ?? {}
      if (!isText(heading)) fail(`"${lang}" needs a heading`)
      const blocks: unknown[] = Array.isArray(body) ? body : []
      if (!blocks.length || !blocks.every((b) => (Array.isArray(b) ? b.length > 0 && b.every(isText) : isText(b))))
        fail(`"${lang}" needs a body of paragraphs (text) and lists (of text), none of them empty`)
      const unknown = [heading, ...blocks].flat().flatMap((t) => String(t).match(/@@\w+@@/g) ?? []).find((p) => !PLACEHOLDERS.includes(p))
      if (unknown) fail(`"${lang}" has ${unknown}, which nothing fills in (there are ${PLACEHOLDERS.join(', ')})`)
    }
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

function isDay(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const day = new Date(value)
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value) // not February 30
}
