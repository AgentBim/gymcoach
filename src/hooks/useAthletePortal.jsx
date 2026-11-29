import { createContext, useCallback, useContext, useEffect, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { computeBestStreak, isDueOnDate, resolveDay, todayLocal } from '../lib/streaks'
import { computeStreaks } from '../lib/streakData'
import { loadAthletePortal } from '../lib/athleteDataLoad'
import { useCollectionLoad } from './useCollectionLoad'

const PortalContext = createContext(null)

export function AthletePortalProvider({ athlete, children }) {
  const athleteId = athlete?.id
  const programId = athlete?.active_program_id
  const startedOn = athlete?.program_started_on
  const cachedStreak = athlete?.current_streak
  const computedDate = athlete?.streak_last_computed_date
  // Primitive dependencies keep focus/polling refreshes stable even when auth
  // returns a new object for the same athlete.
  const load = useCallback(async signal => {
    const athleteRow = { id: athleteId, active_program_id: programId, program_started_on: startedOn, current_streak: cachedStreak, streak_last_computed_date: computedDate }
    const raw = await loadAthletePortal(supabase, athleteRow, signal)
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
    const streakInfo = computeStreaks([athleteRow], programsById, daysByProgram, new Map([[athleteId, completed]]), new Map([[athleteId, overrides]]), { persist: false }).get(athleteId)
    const dueCheck = d => isDueOnDate(d, program, startedOn, cells, overrides)
    const today = todayLocal()
    const best = Math.max(streakInfo.streak, computeBestStreak({ today, completedDates: completed, dueCheck }))
    const readAt = raw.thread?.athlete_read_at ? new Date(raw.thread.athlete_read_at).getTime() : 0
    return {
      today, program, cells, overrides, meta, assigned, feedback, feedbackByDate, completed, messages: raw.messages, requests: raw.requests,
      coachName: raw.coachName, streak: streakInfo.streak, best, todayLogged: streakInfo.todayLogged,
      coachUnread: raw.messages.some(m => m.sender !== 'athlete' && new Date(m.created_at).getTime() > readAt),
    }
  }, [athleteId, programId, startedOn, cachedStreak, computedDate])

  const result = useCollectionLoad(athleteId ? `athlete:${athleteId}:${programId || ''}:${startedOn || ''}` : null, load, null)
  const { reload } = result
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
    const planFor = date => {
      const d = resolveDay(date, data.program, startedOn, data.cells, data.overrides)
      const w = d.workoutId ? data.meta[d.workoutId] : null
      return { ...d, workout: w || null, name: w?.name || '' }
    }
    return { ...data, ...common, planFor }
  }, [data, loading, refreshing, error, hasData, athlete, startedOn, reload])

  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>
}

export function useAthletePortal() {
  return useContext(PortalContext)
}
