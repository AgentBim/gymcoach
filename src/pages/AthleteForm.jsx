import { useState, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { coachNotes, loadCoachAthlete } from '../lib/athleteProfile'
import { useAuth } from '../hooks/useAuth'
import Layout from '../components/Layout'
import UnsavedChanges from '../components/UnsavedChanges'

const LEVELS = ['Level 1','Level 2','Level 3','Level 4','Level 5','Level 6','Level 7','Level 8','Level 9','Level 10','Elite']

export default function AthleteForm() {
  const { id } = useParams()
  const isEdit = Boolean(id)
  const { user } = useAuth()
  const navigate = useNavigate()

  const [fullName, setFullName] = useState('')
  const [group, setGroup] = useState('')
  const [level, setLevel] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const [saved, setSaved] = useState(['', '', '', ''])
  const dirty = [fullName, group, level, notes].some((value, i) => value !== saved[i])

  const [loadedId, setLoadedId] = useState(null)
  const [loading, setLoading] = useState(isEdit)
  const [attempt, setAttempt] = useState(0)
  const ready = !isEdit || loadedId === id

  useEffect(() => {
    if (!isEdit || !user?.id) return
    let cancelled = false
    setLoadedId(null)
    setLoading(true)
    setError('')
    loadCoachAthlete(supabase, id, user.id).then(({ data, error: failure }) => {
      if (cancelled) return
      if (failure || !data) {
        setError('Could not load this athlete. Your roster and notes haven’t changed.')
      } else {
        setFullName(data.full_name)
        setGroup(data.group_name || '')
        setLevel(data.level || '')
        setNotes(coachNotes(data))
        setSaved([data.full_name, data.group_name || '', data.level || '', coachNotes(data)])
        setLoadedId(id)
      }
    }).catch(() => {
      if (!cancelled) setError('Could not load this athlete. Your roster and notes haven’t changed.')
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [id, isEdit, user?.id, attempt])

  async function save() {
    if (!ready || saving) return
    if (!fullName.trim()) { setError('Name is required'); return }
    setSaving(true)
    setError('')
    try {
      const { data, error: failure } = await supabase.rpc('save_coach_athlete_profile', {
        p_athlete_id: id || null, p_full_name: fullName, p_group_name: group,
        p_level: level, p_notes: notes,
      })
      if (failure || !data) throw new Error('Save failed')
      navigate(isEdit ? `/athletes/${id}` : '/athletes')
    } catch {
      setError('Could not save this athlete. Your changes are still here. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!window.confirm(`Remove ${fullName || 'this athlete'} from your roster? Their history is deleted with them.`)) return
    const { error: e } = await supabase.from('athletes').delete().eq('id', id)
    if (e) { setError(e.message); return }
    navigate('/athletes')
  }

  const inp = { background: 'var(--br)', border: '1px solid rgba(255,255,255,.07)', borderRadius: 8, color: 'var(--tx)', padding: '10px 12px', fontSize: 14, outline: 'none', width: '100%', fontFamily: 'var(--font-sans)' }

  return (
    <Layout>
      <UnsavedChanges signOutOnly dirty={dirty} saving={saving} noun="athlete" />
      <div style={{ maxWidth: 500, margin: '0 auto', padding: '24px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
          <button onClick={() => navigate('/athletes')} style={{ background: 'none', border: 'none', color: 'var(--mu)', fontSize: 20, cursor: 'pointer', padding: 0, lineHeight: 1 }}>←</button>
          <h1 style={{ fontSize: 20, fontWeight: 700 }}>{isEdit ? 'Edit athlete' : 'Add athlete'}</h1>
        </div>

        {!ready ? (
          <div>
            <p role={loading ? 'status' : 'alert'}>{loading ? 'Loading athlete…' : error || 'Loading athlete…'}</p>
            {!loading && error && <button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button>}
          </div>
        ) : <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <div style={{ fontSize: 11, color: 'var(--mu)', marginBottom: 5 }}>Full name *</div>
            <input style={inp} value={fullName} onChange={e => setFullName(e.target.value)} placeholder="Aaliyah Johnson" />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--mu)', marginBottom: 5 }}>Group</div>
              <input style={inp} value={group} onChange={e => setGroup(e.target.value)} placeholder="Group A" />
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--mu)', marginBottom: 5 }}>Level</div>
              <select value={level} onChange={e => setLevel(e.target.value)} style={{ ...inp, appearance: 'none', WebkitAppearance: 'none' }}>
                <option value="">— select —</option>
                {LEVELS.map(l => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
          </div>

          <div>
            <div style={{ fontSize: 11, color: 'var(--mu)', marginBottom: 5 }}>Private coach notes</div>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Injury history, focus areas, goals..."
              style={{ ...inp, height: 80, resize: 'none', lineHeight: 1.5 }} />
          </div>

          {error && <p role="alert" style={{ fontSize: 12, color: '#E2695A' }}>{error}</p>}

          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            <button onClick={() => navigate('/athletes')} style={{ flex: 1, background: 'transparent', border: '1px solid var(--br)', borderRadius: 10, color: 'var(--mu)', padding: 12, fontSize: 13, cursor: 'pointer', minHeight: 46 }}>Cancel</button>
            <button onClick={save} disabled={!ready || saving} style={{ flex: 2, background: 'var(--ac)', color: 'var(--ac-ink)', border: 'none', borderRadius: 10, padding: 12, fontSize: 14, fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.7 : 1, minHeight: 46 }}>
              {saving ? 'Saving...' : isEdit ? 'Update athlete' : 'Add to roster'}
            </button>
          </div>
          {isEdit && (
            <button onClick={remove} style={{ marginTop: 8, background: 'transparent', border: '1px solid rgba(226,105,90,.4)', borderRadius: 10, color: '#E2695A', padding: 12, fontSize: 13, cursor: 'pointer', minHeight: 46 }}>
              Remove athlete
            </button>
          )}
        </div>}
      </div>
    </Layout>
  )
}
