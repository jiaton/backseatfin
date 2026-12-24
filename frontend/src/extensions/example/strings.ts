import { useT } from '@/lib/i18n'
import type { Lang } from '@/player/i18n'

const en = { hello: 'Videos from example.com', newest: 'New', popular: 'Popular', play: 'Play the first one', account: 'Example Videos: no account needed' }
type Strings = Record<keyof typeof en, string>
const zh: Strings = { hello: '来自 example.com 的视频', newest: '最新', popular: '热门', play: '播放第一个', account: 'Example Videos：无需账号' }

/** The extension's own table, in the app's language (English where it has none). */
const TABLES: Partial<Record<Lang, Strings>> = { en, zh }

export function useExampleStrings(): Strings {
  return TABLES[useT().lang] ?? en
}
