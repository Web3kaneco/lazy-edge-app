// How the app looks and opens, chosen by the user in Settings (2026-11-21: a dark mode switch, and "settings for the users if they want to
// change how things are configured"). Kept on this computer only: none of it
// changes what a bot trades, so it never goes in the settings documents.
import { useEffect, useState } from 'react'

// One look (2026-12-15, the LazyEdge brand guide's "Primetime broadcast":
// one warm near-black ground on every screen), so there is no theme to pick.
export interface Prefs {
  textSize: 'standard' | 'large'
  // Every bot's Advanced settings open, rather than folded under the card.
  advancedOpen: boolean
  // The screen the app opens on.
  startScreen: 'Home' | 'Bots'
  // Screens for advanced traders (2026-12-15: Speed) in the menu. Off hides
  // them only from the menu; one still shows while its lane is buying.
  advancedScreens: boolean
}

const KEY = 'ui.prefs'
export const DEFAULT_PREFS: Prefs = { textSize: 'standard', advancedOpen: false, startScreen: 'Home', advancedScreens: false }

function read(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>
    return {
      textSize: v.textSize === 'large' ? 'large' : 'standard',
      advancedOpen: v.advancedOpen === true,
      startScreen: v.startScreen === 'Bots' ? 'Bots' : 'Home',
      advancedScreens: v.advancedScreens === true
    }
  } catch { return { ...DEFAULT_PREFS } }
}

let current = read()
const listeners = new Set<(p: Prefs) => void>()
export function applyPrefs(p: Prefs = current): void {
  document.documentElement.dataset.text = p.textSize
}

export function getPrefs(): Prefs { return current }

export function setPrefs(change: Partial<Prefs>): void {
  current = { ...current, ...change }
  try { localStorage.setItem(KEY, JSON.stringify(current)) } catch { /* kept for this session only */ }
  applyPrefs()
  for (const l of listeners) l(current)
}

export function usePrefs(): Prefs {
  const [p, setP] = useState(current)
  useEffect(() => { listeners.add(setP); return () => { listeners.delete(setP) } }, [])
  return p
}
