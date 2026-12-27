import { useEffect, useRef } from 'react'
import { coachUpdateText } from '../lib/coachUpdate'
import { Button } from './ui'

const MARK_TEXT = {
  restart: 'Changed by your coach. Start again.',
  repeat: 'Listed more than once. Start again.',
  changed: 'Changed by your coach.',
  new: 'Added by your coach.',
}

export function CoachMark({ mark }) {
  return mark ? <span className="workout-coach-mark">{MARK_TEXT[mark]}</span> : null
}

/** What a coach's change did to the athlete's saved sets. */
export function CoachUpdateNotice({ update, lead, onDismiss }) {
  const notice = useRef(null)
  const text = update && !update.seen ? coachUpdateText(update) : ''
  // Refreshing the workout can remove the button that had focus. Never take
  // focus from something the athlete is using, such as the note.
  useEffect(() => {
    if (text && (!document.activeElement || document.activeElement === document.body)) notice.current?.focus()
  }, [text])
  if (!text) return null
  return <div ref={notice} tabIndex={-1} className="workout-session-notice is-coach-update" role="alert">
    {lead && <strong>{lead} </strong>}{text}
    {onDismiss && <><br /><Button onClick={onDismiss} style={{ minHeight: 44 }}>Got it</Button></>}
  </div>
}
