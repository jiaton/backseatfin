import { detectLang } from '@/player/i18n'

/** /privacy and /terms hold both languages; show one (the app's saved language, else the
 * browser's; anything but Chinese reads English) and let the buttons switch. */
function showLanguage(lang: string) {
  for (const article of Array.from(document.querySelectorAll('article'))) {
    article.hidden = article.lang !== lang
    if (!article.hidden) document.title = `${article.querySelector('h1')?.textContent} · BackseatFin`
  }
  for (const button of Array.from(document.querySelectorAll<HTMLElement>('#languages button'))) {
    button.setAttribute('aria-pressed', String(button.dataset.lang === lang))
  }
  document.documentElement.lang = lang
}

const languages = document.getElementById('languages')
if (languages) {
  languages.hidden = false
  languages.addEventListener('click', (e) => {
    const lang = (e.target as HTMLElement).closest<HTMLElement>('button')?.dataset.lang
    if (lang) showLanguage(lang)
  })
  showLanguage(detectLang() === 'zh' ? 'zh-CN' : 'en')
}
