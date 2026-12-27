import { useCallback, useEffect } from 'react'
import { useCollectionLoad } from '../hooks/useCollectionLoad'
import { supabase } from './supabase'
import { buildThreads } from './inbox'
import { readAllRows } from './readAllRows'

const HISTORY_DAYS = 90
const FEEDBACK_DAYS = 21

export function useInbox(coachId) {
  const load = useCallback(async signal => {
    const since = d => new Date(Date.now() - d * 86400000).toISOString()
    const messageStart = since(HISTORY_DAYS), feedbackStart = since(FEEDBACK_DAYS)
    const [athletes, messages, feedback, states, requests] = await Promise.all([
      readAllRows(() => supabase.from('athletes').select('id, full_name, group_name, user_id, active_program_id, program_started_on')
        .eq('coach_id', coachId).order('full_name').order('id'), signal),
      readAllRows(() => supabase.from('messages').select('*').eq('coach_id', coachId)
        .gte('created_at', messageStart).order('created_at', { ascending: false }).order('id'), signal),
      readAllRows(() => supabase.from('workout_feedback').select('id, athlete_id, submitted_at, rpe, emoji_rating, notes, completion_snapshot, workouts(name)')
        .gte('submitted_at', feedbackStart).order('submitted_at', { ascending: false }).order('id'), signal),
      readAllRows(() => supabase.from('thread_state').select('*').eq('coach_id', coachId).order('athlete_id'), signal),
      readAllRows(() => supabase.from('schedule_requests').select('*').eq('coach_id', coachId)
        .order('created_at', { ascending: false }).order('id'), signal),
    ])
    return { threads: buildThreads({ athletes, messages, feedback, states, requests }) }
  }, [coachId])
  const { data, reload, loading, error, hasData } = useCollectionLoad(coachId, load, { threads: [] })
  useEffect(() => {
    if (!coachId) return
    const refresh = () => { reload() }
    const timer = setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [coachId, reload])
  return { ...data, reload, loading, error, hasData }
}
