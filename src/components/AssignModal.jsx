import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { Avatar, Button, CheckRow, Dialog, EmptyState } from './ui'

// Assign a workout to athletes (mockup "Assign workout"): toggle who has it,
// Save applies the difference. mode="links" instead lists each assigned
// athlete's own share link to copy (assignment tokens are per athlete).
export default function AssignModal({ workout, mode = 'assign', onClose, onSaved }) {
  const { user } = useAuth()
  const [athletes, setAthletes] = useState([])
  const [existing, setExisting] = useState(new Map()) // athleteId -> { id, token }
  const [draft, setDraft] = useState(new Set())
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(null)

  useEffect(() => {
    let active = true
    Promise.all([
      supabase.from('athletes').select('id, full_name, group_name').eq('coach_id', user.id).order('full_name'),
      supabase.from('workout_assignments').select('id, athlete_id, assignment_token').eq('workout_id', workout.id).is('revoked_at', null).gt('expires_at', new Date().toISOString()),
    ]).then(([athletesResult, assignmentsResult]) => {
      if (athletesResult.error || assignmentsResult.error) throw new Error('Could not load workout assignments. Reopen this dialog to retry.')
      if (!active) return
      const map = new Map(assignmentsResult.data.map(a => [a.athlete_id, { id: a.id, token: a.assignment_token }]))
      setAthletes(athletesResult.data)
      setExisting(map)
      setDraft(new Set(map.keys()))
      setReady(true)
    }).catch(failure => { if (active) setError(failure.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [user.id, workout.id])

  async function save() {
    if (!ready || saving) return
    setSaving(true)
    setError('')
    const added = [...draft].filter(id => !existing.has(id))
    const removed = [...existing.keys()].filter(id => !draft.has(id))
    const { error: failure } = await supabase.rpc('assign_workout_roster', {
      p_workout_id: workout.id, p_add: added, p_remove: removed, p_expected: [...existing.keys()].sort(),
    })
    setSaving(false)
    if (failure) { setError(failure.message); return }
    onSaved?.(draft.size, added.length || removed.length ? true : false)
    onClose()
  }

  function copy(athleteId) {
    const t = existing.get(athleteId)?.token
    if (!t) return
    navigator.clipboard.writeText(`${window.location.origin}/share/${t}`)
    setCopied(athleteId)
    setTimeout(() => setCopied(null), 2000)
  }

  if (mode === 'links') {
    const list = athletes.filter(a => existing.has(a.id))
    return (
      <Dialog title="Athlete links" subtitle={`${workout.name}. Each athlete has their own link.`} onClose={onClose}
        footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        {loading && <p role="status">Loading assignments?</p>}
        {error && <p role="alert">{error}</p>}
        {ready && list.length === 0 && <EmptyState>Not assigned to anyone yet.</EmptyState>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {list.map(a => (
            <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', border: '1px solid var(--br2)', borderRadius: 12 }}>
              <Avatar name={a.full_name} size={28} />
              <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>{a.full_name}</span>
              <Button size="sm" icon={copied === a.id ? 'check' : 'link'} onClick={() => copy(a.id)}>{copied === a.id ? 'Copied' : 'Copy link'}</Button>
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
        {loading && <p role="status">Loading assignments?</p>}
        {ready && athletes.length === 0 && <EmptyState>No athletes yet. Add one from the Athletes page.</EmptyState>}
        {athletes.map(a => (
          <CheckRow key={a.id} checked={draft.has(a.id)} onChange={() => setDraft(d => { const n = new Set(d); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n })}>
            <Avatar name={a.full_name} size={28} />
            <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>{a.full_name}</span>
            {a.group_name && <span style={{ fontSize: 12, color: 'var(--mu)' }}>{a.group_name}</span>}
          </CheckRow>
        ))}
      </div>
      {error && <p role="alert" style={{ fontSize: 12.5, color: '#E2695A' }}>{error}</p>}
    </Dialog>
  )
}
