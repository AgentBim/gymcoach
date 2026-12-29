import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { computeBestStreak, dayFor, dueFor, todayFor, todayLocal } from '../lib/streaks'
import { computeStreaks } from '../lib/streakData'
import { loadAthleteMessages, loadAthletePortal, loadProblem, WORKOUT_META, requireSession, RETRY_MS } from '../lib/athleteDataLoad'
import { loadAthleteCalendar, loadCalendarWorkouts, readAthleteRuns, withCalendar } from '../lib/programCalendar'
import { mondayOfStr } from '../lib/dates'
import { useCollectionLoad } from './useCollectionLoad'

const PortalContext = createContext(null)

export function AthletePortalProvider({ athlete, children }) {
  const athleteId = athlete?.id
  const load = useCallback(async signal => {
    await requireSession(supabase)
    const reading = readAthleteRuns(supabase, athleteId, signal)
    reading.catch(() => {}) // reported below, after the portal's own errors
    const raw = await loadAthletePortal(supabase, athleteId, signal)
    const runs = await reading
    const calendar = runs && await loadAthleteCalendar(supabase, runs, { logged: raw.feedback.map(f => f.completed_date).filter(Boolean) }, signal)
    const athleteRow = withCalendar(raw.athlete, calendar)
    if (signal.aborted) throw new Error('Loading was interrupted. Please try again.')
    const run = calendar?.current
    const program = !calendar ? raw.program : run ? { id: run.program_id, name: run.program_name, duration_weeks: run.duration_weeks } : null
    const meta = {}
    const note = w => { if (w) meta[w.id] = { id: w.id, name: w.name, exercises: w.workout_exercises?.length || 0, prehab: w.workout_prehab?.length || 0, archived: !!w.archived_at } }
    const cells = new Map()
    raw.days.forEach(d => {
      cells.set(`${d.week_number}:${d.day_of_week}`, { workout_id: d.workout_id, day_type: d.day_type, notes: d.notes })
      note(d.workouts)
    })
    const overrides = new Map()
    raw.overrides.forEach(o => {
      overrides.set(o.date, { day_type: o.day_type, workout_id: o.workout_id, notes: o.notes })
      note(o.workouts)
    })
    const assigned = raw.assignments.map(a => a.workouts).filter(w => w && !w.archived_at)
    assigned.forEach(note)
    // Days of a run that has ended or not begun are not in the program above.
    if (calendar) (await loadCalendarWorkouts(supabase, calendar, meta, WORKOUT_META, signal, mondayOfStr(calendar.today))).forEach(note)
    const feedback = raw.feedback
    const feedbackByDate = new Map()
    ;[...feedback].reverse().forEach(f => { if (f.completed_date) feedbackByDate.set(f.completed_date, f) })
    const completed = new Set(feedbackByDate.keys())
    const programsById = new Map(program ? [[program.id, program]] : [])
    const daysByProgram = new Map(program ? [[program.id, cells]] : [])
    const streakInfo = computeStreaks([athleteRow], programsById, daysByProgram, new Map([[athleteId, completed]]), new Map([[athleteId, overrides]])).get(athleteId)
    const dueCheck = d => dueFor(athleteRow, program, cells, overrides, d)
    const today = todayFor(athleteRow)
    const best = Math.max(streakInfo.streak, computeBestStreak({ today, completedDates: completed, dueCheck }))
    return {
      today, athlete: athleteRow, program, cells, overrides, meta, assigned, feedback, feedbackByDate, completed,
      streak: streakInfo.streak, best, todayLogged: streakInfo.todayLogged,
    }
  }, [athleteId])

  const result = useCollectionLoad(athleteId, load, null)
  const loadMessages = useCallback(signal => loadAthleteMessages(supabase, athleteId, signal), [athleteId])
  const messaging = useCollectionLoad(athleteId, loadMessages, null)
  const { reload: reloadTraining } = result
  const { reload: reloadMessages } = messaging
  // The phone has said it lost signal. Only a load that works clears this, so a
  // phone that is wrong about it can't keep the athlete from sending.
  const [signalLost, setSignalLost] = useState(false)
  const reload = useCallback(async () => {
    void reloadMessages()
    const loaded = await reloadTraining()
    if (loaded) setSignalLost(false)
    return loaded
  }, [reloadTraining, reloadMessages])
  // Workouts opened since signing in, for useOpenWorkout.
  const openWorkouts = useRef(new Map()).current
  useEffect(() => {
    const refresh = () => { reload() }
    const timer = setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    const lost = () => { setSignalLost(true); reload() }
    window.addEventListener('offline', lost)
    return () => {
      clearInterval(timer); window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh); window.removeEventListener('offline', lost)
    }
  }, [reload])

  const { data, loading, refreshing, error, failed, hasData } = result
  const problem = signalLost && !failed?.denied ? 'offline' : loadProblem(failed)
  // Weak signal often comes back without the phone saying so.
  const retrying = !!problem && problem !== 'denied' && hasData && !refreshing
  useEffect(() => {
    if (!retrying) return
    const timer = setInterval(() => { if (!document.hidden) reload() }, RETRY_MS)
    return () => clearInterval(timer)
  }, [retrying, reload])
  const value = useMemo(() => {
    const common = { loading, refreshing, error, failed, problem, hasData, ready: hasData && !problem && !refreshing, openWorkouts, athlete, today: data?.today || todayLocal(), refresh: reload }
    if (!data) return common
    const { messages = [], requests = [], coachName = 'Your coach', thread } = messaging.data || {}
    const readAt = thread?.athlete_read_at ? new Date(thread.athlete_read_at).getTime() : 0
    const coachUnread = messages.some(m => m.sender !== 'athlete' && new Date(m.created_at).getTime() > readAt)
    const planFor = date => {
      const d = dayFor(data.athlete, data.program, data.cells, data.overrides, date)
      const w = d.workoutId ? data.meta[d.workoutId] : null
      return { ...d, workout: w || null, name: w?.name || '' }
    }
    return { ...common, ...data, planFor, messages, requests, coachName, coachUnread, messagingError: messaging.error, messagingReady: messaging.hasData && !messaging.error, reloadMessages }
  }, [data, loading, refreshing, error, failed, problem, hasData, openWorkouts, athlete, reload, messaging.data, messaging.error, messaging.hasData, reloadMessages])

  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>
}

export function useAthletePortal() {
  return useContext(PortalContext)
}
