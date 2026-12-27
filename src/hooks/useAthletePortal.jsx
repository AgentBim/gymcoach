import { createContext, useCallback, useContext, useEffect, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { computeBestStreak, isDueOnDate, resolveDay, todayLocal } from '../lib/streaks'
import { computeStreaks } from '../lib/streakData'
import { loadAthleteMessages, loadAthletePortal } from '../lib/athleteDataLoad'
import { useCollectionLoad } from './useCollectionLoad'

const PortalContext = createContext(null)

export function AthletePortalProvider({ athlete, children }) {
  const athleteId = athlete?.id
  const load = useCallback(async signal => {
    const raw = await loadAthletePortal(supabase, athleteId, signal)
    const athleteRow = raw.athlete
    const startedOn = athleteRow.program_started_on
    if (signal.aborted) throw new Error('Loading was interrupted. Please try again.')
    const program = raw.program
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
    const feedback = raw.feedback
    const feedbackByDate = new Map()
    ;[...feedback].reverse().forEach(f => { if (f.completed_date) feedbackByDate.set(f.completed_date, f) })
    const completed = new Set(feedbackByDate.keys())
    const programsById = new Map(program ? [[program.id, program]] : [])
    const daysByProgram = new Map(program ? [[program.id, cells]] : [])
    const streakInfo = computeStreaks([athleteRow], programsById, daysByProgram, new Map([[athleteId, completed]]), new Map([[athleteId, overrides]])).get(athleteId)
    const dueCheck = d => isDueOnDate(d, program, startedOn, cells, overrides)
    const today = todayLocal()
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
  const reload = useCallback(() => {
    void reloadMessages()
    return reloadTraining()
  }, [reloadTraining, reloadMessages])
  useEffect(() => {
    const refresh = () => { reload() }
    const timer = setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('online', refresh) }
  }, [reload])

  const { data, loading, refreshing, error, hasData } = result
  const value = useMemo(() => {
    const common = { loading, refreshing, error, hasData, ready: hasData && !error && !refreshing, athlete, today: data?.today || todayLocal(), refresh: reload }
    if (!data) return common
    const { messages = [], requests = [], coachName = 'Your coach', thread } = messaging.data || {}
    const readAt = thread?.athlete_read_at ? new Date(thread.athlete_read_at).getTime() : 0
    const coachUnread = messages.some(m => m.sender !== 'athlete' && new Date(m.created_at).getTime() > readAt)
    const planFor = date => {
      const d = resolveDay(date, data.program, data.athlete.program_started_on, data.cells, data.overrides)
      const w = d.workoutId ? data.meta[d.workoutId] : null
      return { ...d, workout: w || null, name: w?.name || '' }
    }
    return { ...common, ...data, planFor, messages, requests, coachName, coachUnread, messagingError: messaging.error, messagingReady: messaging.hasData && !messaging.error, reloadMessages }
  }, [data, loading, refreshing, error, hasData, athlete, reload, messaging.data, messaging.error, messaging.hasData, reloadMessages])

  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>
}

export function useAthletePortal() {
  return useContext(PortalContext)
}
