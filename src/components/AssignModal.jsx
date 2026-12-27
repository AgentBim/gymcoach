import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { assignmentIsActive } from '../lib/workoutAssignmentStatus'
import { Avatar, Button, CheckRow, Dialog, EmptyState } from './ui'

// Assign a workout to athletes (mockup "Assign workout"): toggle who has it,
// Save applies the difference. mode="links" instead lists each assigned
// athlete's own share link to copy (assignment tokens are per athlete).
export default function AssignModal({ workout, mode = 'assign', onClose, onSaved }) {
  const { user } = useAuth()
  const [athletes, setAthletes] = useState([])
  const [existing, setExisting] = useState(new Map())
  const [expected, setExpected] = useState([])
  const [draft, setDraft] = useState(new Set())
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setReady(false)
    setError('')
    Promise.all([
      supabase.from('athletes').select('id, full_name, group_name').eq('coach_id', user.id).order('full_name'),
      supabase.from('workout_assignments').select('athlete_id, assignment_token, expires_at, revoked_at').eq('workout_id', workout.id).is('revoked_at', null),
    ]).then(([athletesResult, assignmentsResult]) => {
      if (athletesResult.error || assignmentsResult.error) throw new Error('Could not load workout assignments. Reopen this dialog to retry.')
      if (!active) return
      const map = new Map(assignmentsResult.data.map(a => [a.athlete_id, a]))
      const now = Date.now()
      const activeIds = assignmentsResult.data.filter(a => assignmentIsActive(a, now)).map(a => a.athlete_id).sort()
      setAthletes(athletesResult.data)
      setExisting(map)
      setExpected(activeIds)
      setDraft(new Set(activeIds))
      setReady(true)
    }).catch(failure => { if (active) setError(failure.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [user.id, workout.id])

  async function save() {
    if (!ready || saving) return
    setSaving(true)
    setError('')
    const initial = new Set(expected)
    const added = [...draft].filter(id => !initial.has(id))
    const removed = expected.filter(id => !draft.has(id))
    const { error: failure } = await supabase.rpc('assign_workout_roster', {
      p_workout_id: workout.id, p_add: added, p_remove: removed, p_expected: expected,
    })
    setSaving(false)
    if (failure) { setError(failure.message); return }
    onSaved?.(draft.size, added.length || removed.length ? true : false)
    onClose()
  }

  function copy(athleteId) {
    const assignment = existing.get(athleteId)
    if (!assignmentIsActive(assignment) || !assignment.assignment_token) return
    navigator.clipboard.writeText(`${window.location.origin}/share/${assignment.assignment_token}`)
    setCopied(athleteId)
    setTimeout(() => setCopied(null), 2000)
  }

  if (mode === 'links') {
    const list = athletes.filter(a => existing.has(a.id))
    return (
      <Dialog title="Athlete links" subtitle={`${workout.name}. Each athlete has their own link.`} onClose={onClose}
        footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        {loading && <p role="status">Loading assignments...</p>}
        {error && <p role="alert">{error}</p>}
        {ready && list.length === 0 && <EmptyState>Not assigned to anyone yet.</EmptyState>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {list.map(a => (
            <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', border: '1px solid var(--br2)', borderRadius: 12 }}>
              <Avatar name={a.full_name} size={28} />
              <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>{a.full_name}</span>
              {assignmentIsActive(existing.get(a.id))
                ? <Button size="sm" icon={copied === a.id ? 'check' : 'link'} onClick={() => copy(a.id)}>{copied === a.id ? 'Copied' : 'Copy link'}</Button>
                : <span style={{ fontSize: 12, color: 'var(--mu2)' }}>Expired. Reassign for a new link.</span>}
            </div>
          ))}
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog title={`Assign ${workout.name}`} subtitle="Pick who gets it. They see it in their portal today." onClose={onClose} busy={saving}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} disabled={saving || !ready}>{saving ? 'Saving…' : 'Save'}</Button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {loading && <p role="status">Loading assignments...</p>}
        {ready && athletes.length === 0 && <EmptyState>No athletes yet. Add one from the Athletes page.</EmptyState>}
        {athletes.map(a => (
          <CheckRow key={a.id} checked={draft.has(a.id)} onChange={() => setDraft(d => { const n = new Set(d); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n })}>
            <Avatar name={a.full_name} size={28} />
            <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>{a.full_name}</span>
            {existing.has(a.id) && !assignmentIsActive(existing.get(a.id)) && <span style={{ fontSize: 12, color: 'var(--mu2)' }}>Expired</span>}
            {a.group_name && <span style={{ fontSize: 12, color: 'var(--mu)' }}>{a.group_name}</span>}
          </CheckRow>
        ))}
      </div>
      {error && <p role="alert" style={{ fontSize: 12.5, color: '#E2695A' }}>{error}</p>}
    </Dialog>
  )
}
