import { useEffect, useRef, useState } from 'react'
import { Button } from './ui'

export default function QuickFillButton({ mainCount, disabled, centered, onGenerate, onRandomize }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef(null)
  const menu = useRef(null)
  // On short phones the menu would open behind the fixed Save bar.
  useEffect(() => { if (open) menu.current?.scrollIntoView?.({ block: 'nearest' }) }, [open])
  const choose = action => {
    // The dialog hands focus back to whatever had it, so give it the button.
    trigger.current?.querySelector('button')?.focus()
    setOpen(false)
    action()
  }
  const items = [
    ['Generate by body part', 'Pick body parts and preview before adding', onGenerate],
    ['Randomize', mainCount ? 'Replaces your ' + mainCount + ' exercise' + (mainCount === 1 ? '' : 's') : '6 exercises, balanced across muscle groups', onRandomize],
  ]
  return (
    <div ref={trigger} style={{ position: 'relative', display: 'inline-block' }}>
      <Button onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open} disabled={disabled} icon="tools">Quick fill</Button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
          <div ref={menu} role="menu" aria-label="Quick fill" style={{ position: 'absolute', scrollMarginBottom: 150, ...(centered ? { left: '50%', transform: 'translateX(-50%)' } : { right: 0 }), top: 'calc(100% + 6px)', width: 'min(290px, calc(100vw - 50px))', zIndex: 41, background: 'var(--s2)', border: '1px solid var(--br2)', borderRadius: 10, padding: 4, boxShadow: '0 12px 32px rgba(0,0,0,.45)' }}>
            {items.map(([title, sub, action]) => (
              <button key={title} type="button" role="menuitem" onClick={() => choose(action)} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', border: 'none', borderRadius: 8, background: 'transparent', color: 'var(--tx)', cursor: 'pointer' }}>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 600 }}>{title}</span><span style={{ display: 'block', fontSize: 12, color: 'var(--mu2)', marginTop: 2 }}>{sub}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
