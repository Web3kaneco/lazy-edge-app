import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { CrashGuard } from './Crash'
// The LazyEdge brand guide's four faces, bundled into the app so they work
// offline and need no outside request (the page's security policy allows
// none): Anton for headlines, Barlow Condensed for scores and the big number,
// Barlow for every sentence, button and label, IBM Plex Mono for numbers in
// tables and eyebrow labels.
import '@fontsource/anton/400.css'
import '@fontsource/barlow-condensed/600.css'
import '@fontsource/barlow-condensed/700.css'
import '@fontsource/barlow/400.css'
import '@fontsource/barlow/600.css'
import '@fontsource/barlow/700.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import './styles.css'
import { applyPrefs } from './prefs'

// The text size before the first paint.
applyPrefs()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashGuard>
      <App />
    </CrashGuard>
  </StrictMode>
)
