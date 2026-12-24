import { expect, it } from 'vitest'

import { privacySections as example } from '@/extensions/example/privacy'

import source from '../../privacy.html?raw'
import { addPrivacySections, type PrivacySection } from './privacy-sections'

const MARKS = ['        <!-- extensions: en -->\n', '        <!-- extensions: zh -->\n']
/** The page without its two marks: what a build without extensions has to give. */
const plain = MARKS.reduce((html, mark) => html.replace(mark, ''), source)
// The page's own dates change with its text: the tests bring their own.
const dated = source.replace(/Last updated: [^<]+/, 'Last updated: March 9, 2026').replace(/最后更新：[^<]+/, '最后更新：2026 年 3 月 9 日')

const section = (over: Partial<PrivacySection> = {}): PrivacySection => ({
  id: 'test',
  updated: '2026-03-10',
  en: { heading: 'Test Videos', body: ['Stored here:', ['one thing', 'another'], 'Nothing else.'] },
  zh: { heading: '测试视频', body: ['保存在这里：', ['一项', '另一项'], '没有别的。'] },
  ...over,
})
const articles = (html: string) => Array.from(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('article'))
const dates = (html: string) => articles(html).map((a) => a.querySelector('.updated')!.textContent)

it('no extension: the page is the same, byte for byte', () => {
  expect(source.length - plain.length).toBe(MARKS.join('').length)
  expect(addPrivacySections(source, [])).toBe(plain)
})

it('a section stands in both articles, after what BackseatFin stores', () => {
  const [en, zh] = articles(addPrivacySections(source, [section()]))
  for (const [article, before, heading, texts] of [
    [en, 'What is stored on this server', 'Test Videos', ['Stored here:', 'one thing', 'another', 'Nothing else.']],
    [zh, '这台服务器上保存了什么', '测试视频', ['保存在这里：', '一项', '另一项', '没有别的。']],
  ] as const) {
    const headings = Array.from(article.querySelectorAll('h2'), (h) => h.textContent)
    expect(headings.indexOf(heading)).toBe(headings.indexOf(before) + 1)
    const added = article.querySelector('section[data-extension="test"]')!
    expect(Array.from(added.querySelectorAll('p, li'), (e) => e.textContent)).toEqual(texts)
    expect(added.querySelectorAll('ul > li')).toHaveLength(2)
  }
})

it('changes nothing else on the page', () => {
  const page = addPrivacySections(dated, [section({ updated: '2026-01-01' })])
  expect(page.replace(/\n {8}<section [^]*?<\/section>\n/g, '')).toBe(addPrivacySections(dated, []))
})

it('several extensions stand in their order', () => {
  const page = addPrivacySections(source, [section(), section({ id: 'second' })])
  for (const article of articles(page))
    expect(Array.from(article.querySelectorAll('section'), (s) => s.dataset.extension)).toEqual(['test', 'second'])
})

it('text is text: HTML and replacement patterns come out as written', () => {
  const nasty = `<script>alert("1")</script> & <b>'x'</b> $& $1 $\` &amp;`
  const text = { heading: nasty, body: [nasty, [nasty]] }
  const page = addPrivacySections(source, [section({ id: '"><i>', en: text, zh: text })])
  expect(page).not.toContain('<script>alert')
  for (const article of articles(page)) {
    const added = article.querySelector('section')!
    expect(added.dataset.extension).toBe('"><i>')
    expect(added.querySelectorAll('script, b, i')).toHaveLength(0)
    expect(Array.from(added.querySelectorAll('h2, p, li'), (e) => e.textContent)).toEqual([nasty, nasty, nasty])
  }
})

it.each([
  ['a later one', ['2026-03-10'], 'March 10, 2026', '2026 年 3 月 10 日'],
  ['an earlier one', ['2025-12-31'], 'March 9, 2026', '2026 年 3 月 9 日'],
  ['the same day', ['2026-03-09'], 'March 9, 2026', '2026 年 3 月 9 日'],
  ['the latest of several', ['2026-04-01', '2027-01-02', '2025-01-01'], 'January 2, 2027', '2027 年 1 月 2 日'],
])('the page shows the later date: %s', (_name, updated, en, zh) => {
  const page = addPrivacySections(dated, updated.map((day, i) => section({ id: `s${i}`, updated: day })))
  expect(dates(page)).toEqual([`Last updated: ${en}`, `最后更新：${zh}`])
})

it("the page's own two dates are the same day, as the build step writes them", () => {
  // An old section makes it write the page's own (English) date into both articles.
  expect(dates(addPrivacySections(source, [section({ updated: '2020-01-01' })]))).toEqual(dates(source))
})

it.each<[string, unknown, RegExp]>([
  ['no list', undefined, /must export privacySections, a list/],
  ['no id', [section({ id: ' ' })], /needs an id/],
  ['an id twice', [section(), section()], /"test": this id is there twice/],
  ['no such day', [section({ updated: '2026-02-30' })], /YYYY-MM-DD/],
  ['a date in words', [section({ updated: 'March 9, 2026' })], /YYYY-MM-DD/],
  ['no Chinese', [{ ...section(), zh: undefined }], /"zh" needs a heading/],
  ['an empty body', [section({ en: { heading: 'x', body: [] } })], /"en" needs a body/],
  ['an empty list', [section({ en: { heading: 'x', body: [[]] } })], /"en" needs a body/],
  ['something else in it', [section({ en: { heading: 'x', body: [{ html: '<b>' } as never] } })], /"en" needs a body/],
  ['an unknown placeholder', [section({ en: { heading: 'x', body: ['Ask @@OPERATOR@@'] } })], /@@OPERATOR@@/],
])('stops the build: %s', (_name, sections, message) => {
  expect(() => addPrivacySections(source, sections as PrivacySection[])).toThrow(message)
})

it('stops the build when the page has lost a mark or a date', () => {
  expect(() => addPrivacySections(plain, [])).toThrow(/a place for extensions/)
  expect(() => addPrivacySections(source.replace(MARKS[1], ''), [section()])).toThrow(/a place for extensions/)
  expect(() => addPrivacySections(source.replace('最后更新：', '更新：'), [section()])).toThrow(/dates/)
})

it('the example extension has a section that passes', () => {
  expect(articles(addPrivacySections(source, example)).map((a) => a.querySelectorAll('section').length)).toEqual([1, 1])
})
