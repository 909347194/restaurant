import type { ConsumerStorePublic, ConsumerThemePreset } from '@restaurant/shared'

export type ConsumerThemeConfig = Pick<ConsumerStorePublic, 'themePreset'> &
  Partial<
    Pick<ConsumerStorePublic, 'accentColor' | 'logoUrl' | 'coverUrl' | 'heroTitle' | 'announcement'>
  >

/** 与 main.css 中主题主色保持一致（首页未进入门店时的基础色） */
export const CONSUMER_THEME_COLORS: Record<ConsumerThemePreset, string> = {
  CLASSIC: '#C8452D',
  TEA: '#1C564B',
  COFFEE: '#0B6B4B',
  BISTRO: '#2B2B2B',
  BBQ: '#9A3E1F',
  HOTPOT: '#B42318',
}

export function themeColor(preset: ConsumerThemePreset | undefined | null): string {
  return CONSUMER_THEME_COLORS[preset ?? 'CLASSIC'] ?? CONSUMER_THEME_COLORS.CLASSIC
}

function parseHex(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!match) return null
  const num = Number.parseInt(match[1]!, 16)
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

function readableOn(hex: string): string {
  const rgb = parseHex(hex)
  if (!rgb) return '#ffffff'
  const [r, g, b] = rgb
  const yiq = (r * 299 + g * 587 + b * 114) / 1000
  return yiq >= 160 ? '#1f1f1f' : '#ffffff'
}

/**
 * 应用门店主题：
 * - 基础配色由 data-theme 对应的 CSS 变量决定；
 * - 门店可选强调色（严格 #RRGGBB，后端已校验）通过内联 CSS 变量覆盖主色，不注入任意样式；
 * - 传 null / undefined 回到默认 CLASSIC 主题并清理覆盖。
 */
export function applyTheme(config?: ConsumerThemePreset | ConsumerThemeConfig | null): void {
  const root = document.documentElement
  const normalized: ConsumerThemeConfig =
    typeof config === 'string'
      ? { themePreset: config }
      : config && config.themePreset
        ? config
        : { themePreset: 'CLASSIC' }
  root.dataset.theme = normalized.themePreset

  const accent = normalized.accentColor ? parseHex(normalized.accentColor) : null
  if (accent) {
    const [r, g, b] = accent
    const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
    root.style.setProperty('--c-primary', hex)
    root.style.setProperty('--c-on-primary', readableOn(hex))
    root.style.setProperty('--c-primary-weak', `rgba(${r}, ${g}, ${b}, 0.12)`)
  } else {
    root.style.removeProperty('--c-primary')
    root.style.removeProperty('--c-on-primary')
    root.style.removeProperty('--c-primary-weak')
  }

  const bg = getComputedStyle(root).getPropertyValue('--c-bg').trim()
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta && bg) meta.setAttribute('content', bg)
}
