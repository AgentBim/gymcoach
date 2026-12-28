import { useId, useRef, useState } from 'react'
import { EVEN, isEven, levelOf } from '../lib/bodyPartBalance'
import { MUSCLE_COLORS } from '../lib/theme'
import { Icon } from './ui'
import './BalanceSliders.css'

const THUMB = 24
const SLOP = 8
const clamp = level => Math.min(100, Math.max(0, Math.round(level)))
// Dragging settles on None and Even when close, so both are easy to hit exactly.
const settle = level => level < 4 ? 0 : Math.abs(level - EVEN) < 4 ? EVEN : clamp(level)
const partColors = part => ({ '--part': MUSCLE_COLORS[part].color, '--part-soft': MUSCLE_COLORS[part].bg })

// A mouse sets the level at once. A finger has to move sideways first, or tap,
// so scrolling past never changes anything.
function Slider({ part, level, count, off, onChange }) {
  const lane = useRef(null), input = useRef(null), press = useRef(null)
  const [held, setHeld] = useState(false)
  const travel = () => lane.current.getBoundingClientRect().width - THUMB
  const levelAt = x => (x - lane.current.getBoundingClientRect().left - THUMB / 2) / travel() * 100
  const nearThumb = x => Math.abs(levelAt(x) - level) / 100 * travel() <= THUMB / 2

  function hold(e, from) {
    Object.assign(press.current, { live: true, x: e.clientX, from })
    lane.current.setPointerCapture?.(e.pointerId)
    input.current.focus({ preventScroll: true })
    setHeld(true)
  }
  function down(e) {
    if (off || press.current?.id != null || (e.pointerType !== 'touch' && e.button !== 0)) return
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
    if (e.pointerType === 'touch') return
    const from = nearThumb(e.clientX) ? level : settle(levelAt(e.clientX))
    hold(e, from)
    if (from !== level) onChange(from)
  }
  function move(e) {
    const p = press.current
    if (!p || p.id !== e.pointerId || p.scrolling) return
    if (!p.live) {
      const across = Math.abs(e.clientX - p.x), along = Math.abs(e.clientY - p.y)
      if (Math.max(across, along) < SLOP) return
      if (along >= across) { p.scrolling = true; return }
      hold(e, level)
      return
    }
    onChange(settle(p.from + (e.clientX - p.x) / travel() * 100))
  }
  function up(e) {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    press.current = null
    setHeld(false)
    if (!p.live) {
      if (!p.scrolling && e.type === 'pointerup') press.current = { tap: true }
      setTimeout(() => { if (press.current?.tap) press.current = null }, 400)
      return
    }
    // Letting go outside the dialog must not count as a click on its backdrop.
    // Any other click is a real one, however soon it comes.
    const stop = event => { if (event.target.tagName === 'DIALOG') event.stopPropagation() }
    window.addEventListener('click', stop, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0)
  }
  // The browser sends no click when the touch only stopped a moving page.
  function tap(e) {
    if (!press.current?.tap) return
    press.current = null
    if (!nearThumb(e.clientX)) onChange(settle(levelAt(e.clientX)))
  }
  function key(e) {
    const step = { ArrowRight: 10, ArrowUp: 10, ArrowLeft: -10, ArrowDown: -10 }[e.key]
    if (!step) return
    e.preventDefault()
    onChange(clamp(step > 0 ? Math.floor(level / 10) * 10 + 10 : Math.ceil(level / 10) * 10 - 10))
  }

  const amount = off ? 'Nothing left to add' : level === 0 ? 'None' : `${count} exercise${count === 1 ? '' : 's'}, ${level === EVEN ? 'even share' : 'weight ' + level + ' of 100'}`
  return (
    <div ref={lane} className="balance-lane" data-held={held || undefined} data-off={off || undefined} style={{ '--at': off ? 0 : level / 100 }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
      onMouseDown={e => e.preventDefault()} onClick={tap}>
      <input ref={input} type="range" min={0} max={100} value={off ? 0 : level} disabled={off} aria-label={part} aria-valuetext={amount}
        onKeyDown={key} onChange={e => onChange(clamp(Number(e.target.value)))} />
      <span className="balance-track" /><span className="balance-fill" /><span className="balance-even" /><span className="balance-thumb" />
    </div>
  )
}

// parts: the chosen body parts. counts: exercises each one gets, which the
// generated list matches. available / short: what the library can still offer,
// and the parts that hold less than their share.
export default function BalanceSliders({ parts, weights, counts, total, available, short, note, important, onChange, onReset }) {
  const [open, setOpen] = useState(false)
  const toggle = useRef(null)
  const id = useId()
  const even = isEven(weights, parts)
  const given = parts.reduce((sum, part) => sum + counts[part], 0)
  const isNone = part => available[part] > 0 && levelOf(weights, part) === 0

  function reset() {
    if (even) return
    // While closed, the button leaves with the custom balance.
    if (!open) toggle.current.focus({ preventScroll: true })
    onReset()
  }

  return (
    <div className="balance" role="group" aria-label="Balance">
      <div className="balance-head">
        <button ref={toggle} type="button" className="balance-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          Adjust balance<Icon name="down" size={16} />
        </button>
        {(open || !even) && <button type="button" className="balance-reset" aria-disabled={even || undefined} onClick={reset}>{even ? 'Balanced' : 'Reset to balanced'}</button>}
      </div>
      <div className="balance-strip" aria-hidden="true">
        {parts.flatMap(part => Array(counts[part]).fill(part)).map((part, i) => <span key={i} style={partColors(part)} />)}
        {Array.from({ length: Math.max(0, total - given) }, (_, i) => <span key={'missing' + i} data-missing />)}
      </div>
      <div id={id} className={open ? 'balance-open' : undefined}>
        {open ? <>
          <div className="balance-scale" aria-hidden="true"><div><span>None</span><span>Even</span><span>Most</span></div></div>
          {parts.map(part => (
            <div key={part} className="balance-row" style={partColors(part)}>
              <span className="balance-name">{part}{available[part] ? short.includes(part) && <small>only {available[part]} left</small> : <small>none left</small>}</span>
              <Slider part={part} level={levelOf(weights, part)} count={counts[part]} off={!available[part]} onChange={level => onChange(part, level)} />
              <span className="balance-count" aria-hidden="true" data-zero={!counts[part] || undefined} data-none={isNone(part) || undefined}>{isNone(part) ? 'None' : counts[part]}</span>
            </div>
          ))}
        </> : (
          <ul className="balance-summary">
            {parts.map(part => <li key={part}>{part}<strong>{isNone(part) ? 'None' : counts[part]}</strong></li>)}
          </ul>
        )}
        {(open || important) && <p className="balance-note">{note}</p>}
      </div>
    </div>
  )
}
