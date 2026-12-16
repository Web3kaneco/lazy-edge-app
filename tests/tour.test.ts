import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TOUR } from '../src/renderer/src/tourSteps'

// The walk through (0.11): every step opens a screen the app has, every target
// is tagged somewhere in the app, and the copy follows the brand voice.
const app = readFileSync('src/renderer/src/App.tsx', 'utf8')
const screens = /const SCREENS = \{([\s\S]*?)\} as const/.exec(app)![1]!
const tagged = ['src/renderer/src/App.tsx', 'src/renderer/src/screens/Dashboard.tsx', 'src/renderer/src/screens/Preferences.tsx'].map((f) => readFileSync(f, 'utf8')).join('\n')

describe('the tour', () => {
  it('opens only screens and views the app has', () => {
    for (const s of TOUR) {
      if (!s.screen) continue
      expect(screens, s.title).toMatch(new RegExp(`\\b${s.screen}: \\[[^\\]]*'${s.view}'`))
    }
  })
  it('lights up only tagged targets', () => {
    for (const s of TOUR) {
      if (!s.target) continue
      const nav = s.target.startsWith('nav-') && tagged.includes('data-tour={`nav-${s}`}')
      expect(nav || tagged.includes(`data-tour="${s.target}"`), s.target).toBe(true)
    }
  })
  it('has no contractions and no dashes as separators', () => {
    for (const s of TOUR) {
      const text = `${s.title} ${s.text}`
      expect(text, s.title).not.toMatch(/\b(\w+n't|it's|that's|what's|you're|we're|they're|you'll|we'll|i'm|you've|we've)\b/i)
      expect(text, s.title).not.toMatch(/ [-–—] /)
    }
  })
  it('the update guide reads the same way, and every picture it shows is there', () => {
    const html = readFileSync('docs/update-guide/guide.html', 'utf8')
    const text = html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ')
    expect(text).not.toMatch(/\b(\w+n't|it's|that's|what's|you're|we're|they're|you'll|we'll|i'm|you've|we've)\b/i)
    expect(text).not.toMatch(/ [-–—] /)
    for (const [, img] of html.matchAll(/src="(img\/[^"]+)"/g)) expect(() => readFileSync(`docs/update-guide/${img}`), img).not.toThrow()
  })
})
