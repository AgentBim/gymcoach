import { useState, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useIsMobile } from '../hooks/useIsMobile'
import Layout from '../components/Layout'
import { StreakFlame } from '../components/StreakFlame'
import { useAthleteStreak } from '../hooks/useAthleteStreak'
import { coachNotes } from '../lib/athleteProfile'
import { todayLocal } from '../lib/streaks'
import { MUSCLE_COLORS, levelColor, avatarColor, initials } from '../lib/theme'

function getMuscleGroups(assignment) {
  const groups = new Set(assignment.workouts?.workout_exercises?.map(we => we.exercises?.muscle_group).filter(Boolean))
  return [...groups]
}

export default function AthleteProfile() {
  const { id } = useParams()
  const { user } = useAuth()
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const [athlete, setAthlete]       = useState(null)
  const [assignments, setAssignments] = useState([])
  const [programs, setPrograms]     = useState([])
  const [loading, setLoading]       = useState(true)
  const [copied, setCopied]         = useState(null)
  const [savingProgram, setSavingProgram] = useState(false)
  const [invitingLink, setInvitingLink]   = useState(false)
  const [inviteCopied, setInviteCopied]   = useState(false)
  const [resettingAccess, setResettingAccess] = useState(false)

  const { streak, loading: streakLoading, error: streakError } = useAthleteStreak(id)

  useEffect(() => { fetchData() }, [id])

  async function fetchData() {
    const [{ data: a }, { data: assigns }, { data: progs }] = await Promise.all([
      supabase.from('athletes').select('*, athlete_coach_notes(notes)').eq('id', id).single(),
      supabase.from('workout_assignments')
        .select('*, workouts(id, name, workout_exercises(exercises(muscle_group)))')
        .eq('athlete_id', id).is('revoked_at', null).gt('expires_at', new Date().toISOString())
        .order('assigned_at', { ascending: false }),
      supabase.from('programs').select('id, name, duration_weeks').eq('coach_id', user.id).order('name'),
    ])
    setAthlete(a)
    setAssignments(assigns || [])
    setPrograms(progs || [])
    setLoading(false)
  }

  async function removeAssignment(assignId) {
    await supabase.from('workout_assignments').delete().eq('id', assignId)
    setAssignments(prev => prev.filter(a => a.id !== assignId))
  }

  function copyLink(token) {
    navigator.clipboard.writeText(`${window.location.origin}/share/${token}`)
    setCopied(token)
    setTimeout(() => setCopied(null), 2000)
  }

  async function setActiveProgram(programId) {
    setSavingProgram(true)
    const payload = programId
      ? { active_program_id: programId, program_started_on: athlete.program_started_on || todayLocal() }
      : { active_program_id: null, program_started_on: null }
    const { data } = await supabase.from('athletes').update(payload).eq('id', id).select('*, athlete_coach_notes(notes)').single()
    if (data) setAthlete(data)
    setSavingProgram(false)
  }

  async function setProgramStartedOn(dateStr) {
    setSavingProgram(true)
    const { data } = await supabase.from('athletes').update({ program_started_on: dateStr }).eq('id', id).select('*, athlete_coach_notes(notes)').single()
    if (data) setAthlete(data)
    setSavingProgram(false)
  }

  async function generateInvite() {
    setInvitingLink(true)
    const token = crypto.randomUUID()
    const { data } = await supabase.from('athletes')
      .update({ invite_token: token, invite_sent_at: new Date().toISOString() })
      .eq('id', id).select('*, athlete_coach_notes(notes)').single()
    if (data) setAthlete(data)
    setInvitingLink(false)
  }

  async function resetPortalAccess() {
    if (!confirm(`Reset ${athlete.full_name}'s portal login? Their current login stops working and they'll need a fresh invite link — workout history, streak, and program assignment all stay intact.`)) return
    setResettingAccess(true)
    const { data, error } = await supabase.rpc('reset_athlete_portal_access', { p_athlete_id: id })
    if (data) setAthlete(previous => ({ ...previous, ...data }))
    if (error) console.error(error)
    setResettingAccess(false)
  }

  function copyInviteLink() {
    navigator.clipboard.writeText(`${window.location.origin}/athlete/invite/${athlete.invite_token}`)
    setInviteCopied(true)
    setTimeout(() => setInviteCopied(false), 2000)
  }

  if (loading) return <Layout><div style={{ padding: 40, color: 'var(--mu)' }}>Loading…</div></Layout>
  if (!athlete) return <Layout><div style={{ padding: 40, color: 'var(--mu)' }}>Athlete not found</div></Layout>

  const av = avatarColor(athlete.full_name)
  const lc = levelColor(athlete.level)

  // Aggregate muscle groups across all assignments
  const allGroups = assignments.flatMap(a => getMuscleGroups(a))
  const groupCounts = allGroups.reduce((acc, g) => { acc[g] = (acc[g]||0)+1; return acc }, {})
  const maxCount = Math.max(...Object.values(groupCounts), 1)

  return (
    <Layout>
      {/* ── HEADER ── */}
      <div style={{ padding: isMobile ? `max(14px,calc(var(--sat)+6px)) 16px 10px` : '14px 20px', background: 'var(--s1)', borderBottom: '1px solid var(--br)', display: 'flex', alignItems: 'center', gap: 10, position: isMobile ? 'sticky' : 'static', top: 0, zIndex: 10 }}>
        <button onClick={() => navigate('/roster')} style={{ background: 'var(--br)', border: 'none', borderRadius: 9, width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--mu)', fontSize: 14, cursor: 'pointer', flexShrink: 0 }}>←</button>
        <span style={{ fontSize: 14, fontWeight: 700, flex: 1 }}>Athlete Profile</span>
        <button onClick={() => navigate(`/roster/${id}/edit`)} style={{ background: 'var(--br)', border: 'none', borderRadius: 9, padding: '7px 13px', fontSize: 12, color: 'var(--mu2)', cursor: 'pointer', fontWeight: 500 }}>Edit</button>
      </div>

      <div style={{ maxWidth: 600, margin: '0 auto', padding: isMobile ? '0 0 20px' : '20px 16px' }}>

        {/* ── HERO ── */}
        <div style={{ padding: '20px 16px 18px', background: `linear-gradient(160deg,${av.bg.replace(',.14)',',0.06)')} 0%,transparent 65%)`, borderBottom: '1px solid var(--br)', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
          <div style={{ width: 68, height: 68, background: av.bg, borderRadius: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, fontWeight: 800, color: av.color, marginBottom: 12, fontFamily: 'var(--font-head,sans-serif)' }}>
            {initials(athlete.full_name)}
          </div>
          <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-.02em', fontFamily: 'var(--font-head,sans-serif)', marginBottom: 5 }}>{athlete.full_name}</div>
          <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
            {athlete.level && <span style={{ padding: '3px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600, background: lc.bg, color: lc.color }}>{athlete.level}</span>}
            {athlete.group_name && <span style={{ padding: '3px 10px', borderRadius: 20, fontSize: 11, background: 'var(--br)', color: 'var(--mu2)' }}>{athlete.group_name}</span>}
          </div>
          {/* Stats row */}
          <div style={{ display: 'flex', gap: 24 }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--ac)', lineHeight: 1, fontFamily: 'var(--font-head,sans-serif)' }}>{assignments.length}</div>
              <div style={{ fontSize: 10, color: 'var(--mu)', marginTop: 3 }}>Workouts</div>
            </div>
            <div style={{ width: 1, background: 'var(--br)' }} />
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 20, fontWeight: 800, color: '#6BA9DE', lineHeight: 1, fontFamily: 'var(--font-head,sans-serif)' }}>{Object.keys(groupCounts).length}</div>
              <div style={{ fontSize: 10, color: 'var(--mu)', marginTop: 3 }}>Muscle groups</div>
            </div>
            <div style={{ width: 1, background: 'var(--br)' }} />
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--ac)', lineHeight: 1, fontFamily: 'var(--font-head,sans-serif)' }}>{streakLoading || streakError ? '—' : streak}</div>
              <div style={{ fontSize: 10, color: 'var(--mu)', marginTop: 3 }}>Day streak</div>
            </div>
            {coachNotes(athlete) && <><div style={{ width: 1, background: 'var(--br)' }} />
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 20, lineHeight: 1 }}>📝</div>
              <div style={{ fontSize: 10, color: 'var(--mu)', marginTop: 3 }}>Notes</div>
            </div></>}
          </div>
        </div>

        <div style={{ padding: '16px 16px 0' }}>
          {/* ── NOTES ── */}
          {coachNotes(athlete) && (
            <div style={{ background: 'var(--s1)', border: '1px solid var(--br)', borderRadius: 12, padding: '12px 14px', marginBottom: 16 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 6 }}>Notes</div>
              <div style={{ fontSize: 13, color: 'var(--tx)', lineHeight: 1.6 }}>{coachNotes(athlete)}</div>
            </div>
          )}

          {/* ── ACTIVE PROGRAM ── */}
          <div style={{ background: 'var(--s1)', border: '1px solid var(--br)', borderRadius: 12, padding: '12px 14px', marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.07em' }}>Active program</div>
              {streak > 0 && <StreakFlame streak={streak} size="sm" />}
            </div>
            <select value={athlete.active_program_id || ''} disabled={savingProgram}
              onChange={e => setActiveProgram(e.target.value || null)}
              style={{ width: '100%', background: 'var(--br)', border: '1px solid rgba(255,255,255,.07)', borderRadius: 8, color: 'var(--tx)', padding: '9px 10px', fontSize: 13, outline: 'none', marginBottom: athlete.active_program_id ? 10 : 0 }}>
              <option value="">No active program — plain daily streak</option>
              {programs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {athlete.active_program_id && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--mu)' }}>Started on</span>
                <input type="date" value={athlete.program_started_on || ''} disabled={savingProgram}
                  onChange={e => setProgramStartedOn(e.target.value)}
                  style={{ background: 'var(--br)', border: '1px solid rgba(255,255,255,.07)', borderRadius: 8, color: 'var(--tx)', padding: '6px 8px', fontSize: 12, outline: 'none' }} />
              </div>
            )}
          </div>

          {/* ── PORTAL ACCESS ── */}
          <div style={{ background: 'var(--s1)', border: '1px solid var(--br)', borderRadius: 12, padding: '12px 14px', marginBottom: 16 }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 10 }}>Athlete portal</div>
            {athlete.user_id ? (
              <div>
                <div style={{ fontSize: 13, color: 'var(--ac)', marginBottom: 8 }}>✓ Linked{athlete.email ? ` · ${athlete.email}` : ''}</div>
                <button onClick={resetPortalAccess} disabled={resettingAccess}
                  style={{ width: '100%', padding: 9, background: 'transparent', border: '1px solid var(--br)', borderRadius: 8, color: '#E2695A', fontSize: 12, cursor: 'pointer', opacity: resettingAccess ? 0.7 : 1 }}>
                  {resettingAccess ? 'Resetting...' : '↺ Reset portal access'}
                </button>
              </div>
            ) : athlete.invite_token ? (
              <button onClick={copyInviteLink} style={{ width: '100%', padding: 10, background: 'transparent', border: '1px solid var(--br)', borderRadius: 8, color: inviteCopied ? 'var(--ac)' : 'var(--mu2)', fontSize: 12, cursor: 'pointer' }}>
                {inviteCopied ? '✓ Copied!' : '🔗 Copy invite link'}
              </button>
            ) : (
              <button onClick={generateInvite} disabled={invitingLink} style={{ width: '100%', padding: 10, background: 'rgba(199,228,92,.08)', border: '1px solid rgba(199,228,92,.2)', borderRadius: 8, color: 'var(--ac)', fontSize: 12, fontWeight: 600, cursor: 'pointer', opacity: invitingLink ? 0.7 : 1 }}>
                {invitingLink ? 'Generating...' : 'Invite to portal'}
              </button>
            )}
          </div>

          {/* ── MUSCLE GROUP BREAKDOWN ── */}
          {Object.keys(groupCounts).length > 0 && (
            <div style={{ background: 'var(--s1)', border: '1px solid var(--br)', borderRadius: 12, padding: '12px 14px', marginBottom: 16 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 12 }}>Training focus</div>
              {Object.entries(groupCounts).sort((a,b)=>b[1]-a[1]).map(([group, count]) => {
                const c = MUSCLE_COLORS[group] || { bg: 'var(--br)', color: 'var(--mu2)' }
                const pct = (count / maxCount) * 100
                return (
                  <div key={group} style={{ marginBottom: 9 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--tx)' }}>{group}</span>
                      <span style={{ fontSize: 11, color: 'var(--mu2)' }}>{count} workout{count !== 1 ? 's' : ''}</span>
                    </div>
                    <div style={{ height: 5, background: 'var(--br)', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{ width: `${pct}%`, height: '100%', background: c.color, borderRadius: 3, transition: 'width .4s ease' }} />
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* ── ASSIGNED WORKOUTS ── */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--tx)' }}>Assigned workouts</span>
            <span style={{ fontSize: 12, color: 'var(--mu)' }}>{assignments.length} total</span>
          </div>

          {assignments.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '32px 20px', color: 'var(--mu)', background: 'var(--s1)', border: '1px solid var(--br)', borderRadius: 12 }}>
              <p style={{ fontSize: 14 }}>No workouts assigned yet</p>
              <p style={{ fontSize: 12, marginTop: 4 }}>Assign workouts from the dashboard</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {assignments.map((a, idx) => {
                const groups = getMuscleGroups(a)
                const accent = ['var(--ac)','#6BA9DE','#A184E3','#4FB88A','#E7A23E'][idx % 5]
                return (
                  <div key={a.id} style={{ background: 'var(--s2)', border: '1px solid var(--br)', borderRadius: 13, padding: 14, position: 'relative', overflow: 'hidden' }}>
                    <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: accent, borderRadius: '3px 0 0 3px' }} />
                    <div style={{ paddingLeft: 2 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--tx)', marginBottom: 6 }}>{a.workouts?.name}</div>
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
                        {groups.map(g => {
                          const c = MUSCLE_COLORS[g] || { bg: 'var(--br)', color: 'var(--mu2)' }
                          return <span key={g} style={{ padding: '1px 7px', borderRadius: 20, fontSize: 10, fontWeight: 600, background: c.bg, color: c.color }}>{g}</span>
                        })}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--mu)', marginBottom: 11 }}>
                        Assigned {new Date(a.assigned_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                      </div>
                      <div style={{ borderTop: '1px solid var(--br)', paddingTop: 10, display: 'flex', gap: 7 }}>
                        <button onClick={() => copyLink(a.assignment_token)}
                          style={{ flex: 1, background: 'transparent', border: '1px solid var(--br)', borderRadius: 8, color: copied === a.assignment_token ? 'var(--ac)' : 'var(--mu2)', fontSize: 12, padding: '9px 10px', cursor: 'pointer', minHeight: 38 }}>
                          {copied === a.assignment_token ? '✓ Copied!' : '🔗 Copy link'}
                        </button>
                        <button onClick={() => removeAssignment(a.id)}
                          style={{ background: 'transparent', border: '1px solid var(--br)', borderRadius: 8, color: '#E2695A', fontSize: 12, padding: '9px 12px', cursor: 'pointer', minHeight: 38 }}>Remove</button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </Layout>
  )
}
