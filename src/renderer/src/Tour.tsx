import { useEffect, useState } from 'react'
import { TOUR, tourDone } from './tourSteps'

// The one time walk through (tourSteps.ts). Each step opens its screen through
// onStep, lights up its target with a ring, and explains it in a card at the
// bottom right. Closing at any step counts as seen.
export function Tour({ onStep, onClose }: { onStep: (screen: string, view?: string) => void; onClose: () => void }) {
  const [i, setI] = useState(0)
  const step = TOUR[i]!
  const last = i === TOUR.length - 1

  useEffect(() => {
    if (step.screen) onStep(step.screen, step.view)
    if (!step.target) return
    // After the screen has drawn.
    const t = setTimeout(() => {
      const el = document.querySelector(`[data-tour="${step.target}"]`)
      el?.classList.add('tour-on')
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }, 60)
    return () => { clearTimeout(t); document.querySelectorAll('.tour-on').forEach((e) => e.classList.remove('tour-on')) }
  }, [i])

  const close = (): void => { tourDone(); onClose() }
  return (
    <div className="tour" role="dialog" aria-label="New in this version">
      <div className="tour-count">{i + 1} of {TOUR.length}</div>
      <h2>{step.title}</h2>
      <p>{step.text}</p>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        {!last && <button className="btn ghost" onClick={close}>Skip</button>}
        {i > 0 && <button className="btn" onClick={() => setI(i - 1)}>Back</button>}
        <button className="btn primary" onClick={() => (last ? close() : setI(i + 1))}>{last ? 'Done' : 'Next'}</button>
      </div>
    </div>
  )
}
