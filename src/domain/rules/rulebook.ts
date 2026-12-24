export const RULEBOOK = {
  version: 1,
  banned_words: [
    '不禁',
    '缓缓',
    '微微',
    '顿时',
    '瞬间',
    '仿佛',
    '似乎',
    '一丝',
    '一抹',
  ],
  banned_patterns: [
    { id: 'eye_flash', pattern: '眼中(闪过|划过)一(丝|抹)[^，。]{0,6}' },
    { id: 'heart_tremble', pattern: '(心中|心头)一(震|颤|紧)' },
    { id: 'summary_emotion', pattern: '(这一刻|此时此刻)，?[^。]{0,20}(明白|懂了|意识到)' },
  ],
  thresholds: {
    light_warn: 12,
    heavy_max: 8,
  },
} as const;

export type Rulebook = typeof RULEBOOK;