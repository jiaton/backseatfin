import type { PrivacySection } from '@/extensions/types'

/** On /privacy, in both languages: read by the build only (vite.config.ts). Change `updated`
 * with the text. */
export const privacySections: PrivacySection[] = [
  {
    id: 'example',
    updated: '2026-12-24',
    en: {
      heading: 'Example Videos',
      body: [
        'When you watch Example Videos, this server stores:',
        ['which of its videos you watched, and when;', 'where you stopped in each.'],
        'example.com gets this server’s address and which video is asked for, not who asked. What is stored here is kept until your profile is removed. Questions: @@CONTACT_EN@@',
      ],
    },
    zh: {
      heading: 'Example Videos',
      body: [
        '你观看 Example Videos 时，这台服务器会保存：',
        ['你看过其中哪些视频，以及观看时间；', '每个视频上次看到的位置。'],
        'example.com 会收到这台服务器的地址和所请求的视频，但不知道是谁请求的。这里保存的内容会一直保留到你的档案被移除为止。如有疑问：@@CONTACT_ZH@@',
      ],
    },
  },
]
