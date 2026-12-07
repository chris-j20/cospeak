const defaultTint = "#f97316"
export const tintPresets = [["Orange", defaultTint], ["Green", "#b7d70e"], ["White", "#ffffff"]]
const storageKey = "cospeak:primary-tint"

export function readTint() {
  try {
    const color = localStorage.getItem(storageKey)
    if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase()
  } catch {}
  return defaultTint
}

export function saveTint(color) {
  try { localStorage.setItem(storageKey, color) } catch {}
}

export function tintContrast(color) {
  const [red, green, blue] = color.slice(1).match(/../g).map((pair) => {
    const channel = parseInt(pair, 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
  return { luminance, foreground: luminance >= 0.179 ? "#000" : "#fff" }
}

export function applyTint(color) {
  const { luminance, foreground } = tintContrast(color)
  const style = document.documentElement.style
  style.setProperty("--action-tint", color)
  style.setProperty("--filter-fill", color === defaultTint ? "#e6803c" : color)
  // Keep bright tints visible on light surfaces and dark tints visible on dark surfaces.
  const tint = "var(--action-tint)"
  const tintedInk = `color-mix(in oklch, ${tint} 62%, var(--foreground))`
  const light = luminance > 0.45 ? tintedInk : tint
  const dark = luminance < 0.09 ? tintedInk : tint
  style.setProperty("--working-tint", `light-dark(${light}, ${dark})`)
  style.setProperty("--action-tint-foreground", foreground)
}
