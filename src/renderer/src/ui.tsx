import type { ReactNode } from 'react'

// A small ? that shows a plain English explanation on hover or focus.
export function Tip({ text }: { text: string }) {
  if (!text) return null
  return <span className="tip" tabIndex={0} data-tip={text} aria-label={text} onClick={(e) => e.stopPropagation()}>?</span>
}

// The terminal's wordmark: a cyan LE tile and LAZY EDGE in Barlow Condensed.
// The LazyEdge tag, the same shapes the LazyEdge site's brand script draws
// for the site and the Windows icon (build/icon.ico is made from that script).
// Never redrawn by hand, recoloured or given a glow (the brand guide).
export function BrandTag({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label="LazyEdge">
      <polygon fill="#FF5A1F" points="30.30,22.00 84.10,22.00 73.54,74.80 69.70,78.00 15.90,78.00 26.46,25.20" />
      <polygon fill="#0B0B0D" points="29.80,26.00 31.80,26.00 22.20,74.00 20.20,74.00" />
      <polygon fill="#0B0B0D" points="77.80,26.00 79.80,26.00 70.20,74.00 68.20,74.00" />
      <polygon fill="#F5F3EE" points="33.90,30.50 43.90,30.50 38.10,59.50 47.60,59.50 45.60,69.50 26.10,69.50" />
      <polygon fill="#F5F3EE" points="55.90,30.50 74.90,30.50 73.10,39.50 64.10,39.50 62.90,45.50 69.40,45.50 67.60,54.50 61.10,54.50 59.90,60.50 68.90,60.50 67.10,69.50 48.10,69.50" />
    </svg>
  )
}

export function BrandMark() {
  return (
    <span className="brandmark">
      <BrandTag size={28} />
      <span className="word">LAZYEDGE</span>
    </span>
  )
}

// The segmented control at the top of a screen: one of a few views.
export function Segments<T extends string>({ options, value, onChange }: { options: readonly T[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="segments" role="tablist">
      {options.map((o) => <button key={o} role="tab" aria-selected={o === value} className={o === value ? 'on' : ''} onClick={() => onChange(o)}>{o}</button>)}
    </div>
  )
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <span className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)} role="switch" aria-checked={on}>
      <span className="track" />
      {label}
    </span>
  )
}

// A chip `locked` returns text for is greyed out and cannot be clicked; the
// text says why, on hover.
export function Chips<T extends string>({ options, value, onChange, tips, names, locked }: { options: readonly T[]; value: T[]; onChange: (v: T[]) => void; tips?: (o: T) => string; names?: (o: T) => string; locked?: (o: T) => string | null }) {
  return (
    <div className="chips">
      {options.map((o) => {
        const why = locked?.(o) ?? null
        const text = why ?? tips?.(o) ?? ''
        return (
          <span
            key={o}
            className={`chip ${value.includes(o) ? 'on' : ''}${why ? ' locked' : ''}${text ? ' has-tip' : ''}`}
            data-tip={text || undefined}
            aria-disabled={why ? true : undefined}
            onClick={() => { if (!why) onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o]) }}
          >
            {names ? names(o) : o}
          </span>
        )
      })}
    </div>
  )
}

// A number setting with its measured default beside it, so loosening a guard
// is always visible as a move away from what was measured.
export function NumberField(props: {
  label: string
  value: number
  onChange: (v: number) => void
  measured?: number
  why?: string
  step?: number
  min?: number
  max?: number
  suffix?: string
  tip?: string
}) {
  const moved = props.measured !== undefined && props.value !== props.measured
  return (
    <div className="field">
      <label>{props.label}{props.suffix ? ` (${props.suffix})` : ''}{props.tip && <Tip text={props.tip} />}</label>
      <input
        type="number"
        value={Number.isFinite(props.value) ? props.value : ''}
        step={props.step ?? 1}
        min={props.min}
        max={props.max}
        onChange={(e) => props.onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      />
      {props.measured !== undefined && (
        <span className={`hint ${moved ? 'moved' : ''}`}>
          {moved ? `Measured default ${props.measured}. ` : 'Measured default. '}
          {props.why}
        </span>
      )}
    </div>
  )
}

export function Field({ label, children, hint, tip }: { label: string; children: ReactNode; hint?: ReactNode; tip?: string }) {
  return (
    <div className="field">
      <label>{label}{tip && <Tip text={tip} />}</label>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  )
}
