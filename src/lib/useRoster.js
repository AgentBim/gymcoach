import { useCallback } from 'react'
import { supabase } from './supabase'
import { useCollectionLoad } from '../hooks/useCollectionLoad'
import { todayLocal } from './streaks'
import { computeStreaks, fetchProgramDaysByProgramIds, fetchOverridesByAthleteIds } from './streakData'
import { buildRosterStatus } from './rosterStatus'

const EMPTY_ROSTER = { rows: [], feedback: [], programs: [] }

/**
 * One fetch for everything the coach screens need about the roster: the
 * athletes, their programs, program days and feedback, folded into per-athlete
 * status (streak, week dots, why they need attention). Shared by Today and
 * Athletes so the numbers match.
 */
export function useRoster(coachId) {
  const load = useCallback(async signal => {
    const today = todayLocal()
    const { data: athletes, error } = await supabase
      .from('athletes')
      .select('id, full_name, group_name, level, email, user_id, invite_token, active_program_id, program_started_on, current_streak, streak_last_computed_date')
      .eq('coach_id', coachId)
      .order('full_name')
      .abortSignal(signal)
    if (error || !Array.isArray(athletes)) throw new Error('Couldn’t load athletes.')

    const ids = athletes.map(a => a.id)
    const programIds = [...new Set(athletes.map(a => a.active_program_id).filter(Boolean))]

    const [programsRes, daysByProgram, overridesMap, msgRes, fbRes] = await Promise.all([
      supabase.from('programs').select('id, name, duration_weeks').eq('coach_id', coachId).abortSignal(signal),
      fetchProgramDaysByProgramIds(programIds, signal),
      fetchOverridesByAthleteIds(ids, signal),
      supabase.from('messages').select('id, athlete_id, sender, created_at, unsent_at').eq('coach_id', coachId).eq('sender', 'coach').gte('created_at', new Date(Date.now() - 3 * 86400000).toISOString()).abortSignal(signal),
      ids.length
        ? supabase.from('workout_feedback')
            .select('id, athlete_id, workout_id, completed_date, submitted_at, rpe, emoji_rating, notes, exercises_completed, exercises_total, completion_snapshot, workouts(name)')
            .in('athlete_id', ids)
            .order('submitted_at', { ascending: false })
            .abortSignal(signal)
        : Promise.resolve({ data: [] }),
    ])

    signal.throwIfAborted()
    if ([programsRes, msgRes, fbRes].some(result => result.error || !Array.isArray(result.data))) {
      throw new Error('Couldn’t load roster details.')
    }
    const programs = programsRes.data
    const programsById = new Map(programs.map(p => [p.id, p]))
    const feedback = fbRes.data

    const completedMap = new Map()
    feedback.forEach(f => {
      if (!f.athlete_id || !f.completed_date) return
      if (!completedMap.has(f.athlete_id)) completedMap.set(f.athlete_id, new Set())
      completedMap.get(f.athlete_id).add(f.completed_date)
    })

    const streaks = computeStreaks(athletes, programsById, daysByProgram, completedMap, overridesMap)
    const rows = buildRosterStatus({ athletes, programsById, daysByProgram, feedback, streaks, today, overridesMap, coachMessages: msgRes.data })
    return { rows, feedback, programs }
  }, [coachId])

  const { data, ...status } = useCollectionLoad(coachId, load, EMPTY_ROSTER)
  return { ...data, ...status }
}
