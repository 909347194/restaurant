import type { ConsumerThemePreset } from '@restaurant/shared'

export function applyTheme(theme: ConsumerThemePreset | undefined | null): void {
  const next = theme ?? 'CLASSIC'
  document.documentElement.dataset.theme = next
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--c-bg').trim()
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta && bg) meta.setAttribute('content', bg)
}
