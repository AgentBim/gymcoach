import { useCallback } from 'react'
import { useCollectionLoad } from '../hooks/useCollectionLoad'
import { readAllRows } from './readAllRows'
import { supabase } from './supabase'
import { todayLocal } from './streaks'
import { computeStreaks, fetchProgramDaysByProgramIds, fetchOverridesByAthleteIds } from './streakData'
import { buildRosterStatus } from './rosterStatus'

/**
 * One fetch for everything the coach screens need about the roster: the
 * athletes, their programs, program days and feedback, folded into per-athlete
 * status (streak, week dots, why they need attention). Shared by Today and
 * Athletes so the numbers match.
 */
export function useRoster(coachId) {
  const load = useCallback(async signal => {
    const today = todayLocal()
    const athletes = await readAllRows(() => supabase
      .from('athletes')
      .select('id, full_name, group_name, level, email, user_id, invite_token, active_program_id, program_started_on, current_streak, streak_last_computed_date')
      .eq('coach_id', coachId)
      .order('full_name')
      .order('id'), signal)

    const ids = athletes.map(a => a.id)
    const programIds = [...new Set(athletes.map(a => a.active_program_id).filter(Boolean))]

    const [programs, daysByProgram, overridesMap, coachMessages, feedback] = await Promise.all([
      readAllRows(() => supabase.from('programs').select('id, name, duration_weeks').eq('coach_id', coachId).order('id'), signal),
      fetchProgramDaysByProgramIds(programIds, signal),
      fetchOverridesByAthleteIds(ids, signal),
      readAllRows(() => supabase.from('messages').select('id, athlete_id, sender, created_at, unsent_at').eq('coach_id', coachId).eq('sender', 'coach').gte('created_at', new Date(Date.now() - 3 * 86400000).toISOString()).order('id'), signal),
      ids.length
        ? readAllRows(() => supabase.from('workout_feedback')
            .select('id, athlete_id, workout_id, completed_date, submitted_at, rpe, emoji_rating, notes, exercises_completed, exercises_total, completion_snapshot, workouts(name)')
            .in('athlete_id', ids)
            .order('submitted_at', { ascending: false }).order('id'), signal)
        : [],
    ])

    const programsById = new Map(programs.map(p => [p.id, p]))

    const completedMap = new Map()
    feedback.forEach(f => {
      if (!f.athlete_id || !f.completed_date) return
      if (!completedMap.has(f.athlete_id)) completedMap.set(f.athlete_id, new Set())
      completedMap.get(f.athlete_id).add(f.completed_date)
    })

    const streaks = computeStreaks(athletes, programsById, daysByProgram, completedMap, overridesMap)
    const rows = buildRosterStatus({ athletes, programsById, daysByProgram, feedback, streaks, today, overridesMap, coachMessages })
    return { rows, feedback, programs }
  }, [coachId])

  const result = useCollectionLoad(coachId, load, { rows: [], feedback: [], programs: [] })
  return { ...result.data, loading: result.loading, error: result.error, hasData: result.hasData, reload: result.reload }
}
