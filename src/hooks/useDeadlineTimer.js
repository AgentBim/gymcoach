import { useEffect, useState } from 'react'
import { remainingRunSeconds } from '../lib/runState'

// Browser/PWA background throttling changes callback frequency, not the deadline.
// Visibility/focus events reconcile immediately when an athlete returns.
export function useDeadlineTimer(timer) {
  const [now, setNow] = useState(Date.now)
  const deadline = timer?.deadline || null
  useEffect(() => {
    const tick = () => setNow(Date.now())
    tick()
    if (!deadline || deadline <= Date.now()) return
    const interval = window.setInterval(() => {
      tick()
      if (Date.now() >= deadline) window.clearInterval(interval)
    }, 250)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    window.addEventListener('pageshow', tick)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', tick)
      window.removeEventListener('focus', tick)
      window.removeEventListener('pageshow', tick)
    }
  }, [deadline])
  const left = remainingRunSeconds(timer, Math.max(now, Date.now()))
  return { left, total: timer?.total || 0, active: left > 0 }
}
