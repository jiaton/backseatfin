import { useT } from '@/lib/i18n'
import type { Lang } from '@/player/i18n'

const en = {
  hello: 'Videos from example.com', newest: 'New', popular: 'Popular', play: 'Play the first one', account: 'Example Videos: no account needed',
  list: 'My example list', back: 'Back', note: 'Made up: nothing is removed anywhere.', afterPlay: 'Watched to the end → removed from this list',
  locked: 'This video is locked: it stays in the list.', lockedShort: 'locked',
  busy: 'Busy just now. Try again.', busyShort: 'busy',
}
type Strings = Record<keyof typeof en, string>
const zh: Strings = {
  hello: '来自 example.com 的视频', newest: '最新', popular: '热门', play: '播放第一个', account: 'Example Videos：无需账号',
  list: '我的示例列表', back: '返回', note: '虚构的示例：不会真的移除任何东西。', afterPlay: '看到结尾 → 从这个列表移除',
  locked: '这个视频已锁定，会留在列表里。', lockedShort: '已锁定',
  busy: '现在很忙，请再试一次。', busyShort: '正忙',
}

/** The extension's own table, in the app's language (English where it has none). */
const TABLES: Partial<Record<Lang, Strings>> = { en, zh }

export function useExampleStrings(): Strings {
  return TABLES[useT().lang] ?? en
}
