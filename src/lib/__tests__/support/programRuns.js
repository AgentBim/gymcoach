// The program-run functions of docs/handoffs/program-runs.md, transcribed from
// 20261229040000_program_runs.sql (pull request 58 at 804c0112) into memory. No
// database. Choices are applied straight to the ledger, as a commit would.
const DAY = 86400000
const at = d => Date.parse(d)
export const shift = (d, n) => new Date(at(d) + n * DAY).toISOString().slice(0, 10)
const isodow = d => (new Date(at(d)).getUTCDay() + 6) % 7 + 1
const monday = d => shift(d, 1 - isodow(d))
const least = (...ds) => ds.filter(Boolean).sort()[0] ?? null
const greatest = (...ds) => ds.filter(Boolean).sort().pop() ?? null
const normalEnd = (start, weeks) => shift(start, weeks * 7 - isodow(start))
export class RunError extends Error { constructor(code, message) { super(message); this.code = code } }

/** @param db { athletes, programs, program_days, athlete_day_overrides } as arrays of rows, read live */
export function createRuns(db, clock) {
  const s = { runs: [], enabled: false, released: false, serial: 0 }
  const today = () => clock()
  const program = id => db.programs.find(p => p.id === id)
  const athlete = id => db.athletes.find(a => a.id === id)
  const of = id => s.runs.filter(r => r.athlete_id === id)
  const lastDay = r => least(r.stops_on, s.released ? r.ends_on : null)
  const live = r => !lastDay(r) || lastDay(r) >= today()

  function rawCell(r, day) {
    const o = db.athlete_day_overrides.find(x => x.athlete_id === r.athlete_id && x.date === day)
    const anchor = r.round_from && day >= r.round_from ? r.round_from : monday(r.starts_on)
    const week = 1 + Math.floor((at(day) - at(anchor)) / DAY / 7) % r.duration_weeks
    const template = db.program_days.find(x => x.program_id === r.program_id && x.week_number === week && x.day_of_week === isodow(day) - 1)
    const payload = c => ({ day_type: c?.day_type || 'rest', workout_id: c?.workout_id || null, notes: c?.notes || null })
    return { ...payload(o || template), source: o ? 'override' : 'program', program_day: o && template ? payload(template) : null }
  }
  const withDue = c => ({ ...c, due: c.day_type === 'training' && !!c.workout_id })
  function freeze(r, through) {
    const first = greatest(r.covers_from, r.frozen_through && shift(r.frozen_through, 1)), last = least(through, lastDay(r))
    if (r.closed_at || last < first) return
    for (let d = first; d <= last; d = shift(d, 1)) r.days.set(d, { ...withDue(rawCell(r, d)), program_day: null })
    r.frozen_through = last
  }
  function close(r, last, reason) {
    if (r.closed_at) return
    const end = greatest(shift(r.covers_from, -1), least(last, lastDay(r)))
    freeze(r, end)
    Object.assign(r, { stops_on: end, closed_at: `${today()}T12:00:00Z`, close_reason: reason, version: r.version + 1 })
  }
  const runOn = (id, day) => of(id).filter(r => r.covers_from <= day && (!lastDay(r) || lastDay(r) >= day)).sort((a, b) => a.covers_from < b.covers_from ? 1 : -1)[0] || null
  function cell(id, day) {
    const r = runOn(id, day)
    if (r && r.frozen_through >= day && r.days.has(day)) return r.days.get(day)
    if (r) return withDue(rawCell(r, day))
    const o = db.athlete_day_overrides.find(x => x.athlete_id === id && x.date === day)
    if (o) return withDue({ day_type: o.day_type, workout_id: o.workout_id || null, notes: o.notes || null, source: 'override' })
    const blank = { workout_id: null, notes: null }
    const tracking = least(...of(id).map(x => least(x.recorded_on, x.covers_from)))
    if (!tracking) return { ...blank, day_type: 'training', source: athlete(id).active_program_id ? 'pre_ledger' : 'free', due: true }
    if (day >= tracking) return { ...blank, day_type: 'rest', source: 'gap', due: false }
    const first = of(id).sort((a, b) => least(a.recorded_on, a.covers_from).localeCompare(least(b.recorded_on, b.covers_from)) || a.covers_from.localeCompare(b.covers_from))[0]
    const due = day < first.first_week_on
    return { ...blank, day_type: due ? 'training' : 'rest', source: 'pre_ledger', due }
  }
  function add(id, p, start, from, mode) {
    const end = mode === 'ask' ? normalEnd(start, p.duration_weeks) : null
    if (end && (end < today() || end < from)) throw new RunError('22023', 'PROGRAM_RUN_RETROACTIVE')
    if (from > today() && of(id).some(r => r.covers_from > today() && !r.closed_at)) throw new RunError('23514', 'PROGRAM_RUN_QUEUE_FULL')
    const r = { id: `run-${++s.serial}`, athlete_id: id, coach_id: 'coach', program_id: p.id, program_name: p.name, duration_weeks: p.duration_weeks, starts_on: start, covers_from: from,
      recorded_on: today(), first_week_on: least(...of(id).map(r => r.first_week_on)) || monday(start), round_from: null, ends_on: end, stops_on: null, frozen_through: null, ask: mode !== 'forever', decision: null, version: 1, activated_at: null, closed_at: null, close_reason: null, days: new Map() }
    s.runs.push(r)
    return r
  }
  function project(id) {
    const r = of(id).filter(x => !x.closed_at && live(x)).sort((a, b) => (b.covers_from <= today()) - (a.covers_from <= today()) || (a.covers_from < b.covers_from ? -1 : 1))[0]
    Object.assign(athlete(id), { active_program_id: r?.program_id ?? null, program_started_on: r?.starts_on ?? null })
  }
  const describe = r => {
    if (!r) return null
    const { days, frozen_through, recorded_on, first_week_on, ...rest } = r
    return { ...rest, effective_end: lastDay(r), prompt_on: r.ask && r.ends_on ? shift(r.ends_on, -6) : null,
      status: r.closed_at || lastDay(r) && lastDay(r) < today() ? 'closed' : r.covers_from > today() ? 'queued' : 'active' }
  }
  const head = id => of(id).sort((a, b) => (a.close_reason === 'canceled') - (b.close_reason === 'canceled') || (a.covers_from === b.covers_from ? 0 : a.covers_from < b.covers_from ? 1 : -1) || !!a.closed_at - !!b.closed_at)[0]
  const flags = () => ({ business_date: today(), enabled: s.enabled, calendar_authoritative: s.released })
  function summary(id) {
    const h = head(id), a = athlete(id)
    return { athlete_id: id, history_from: least(...of(id).filter(r => r.stops_on !== shift(r.covers_from, -1)).map(r => r.covers_from)),
      tracking_from: least(...of(id).map(r => least(r.recorded_on, r.covers_from))),
      state: !h ? a.active_program_id ? 'pre_ledger' : 'never_assigned' : runOn(id, today()) ? 'active' : !h.closed_at && h.covers_from > today() ? 'queued' : 'finished',
      legacy_streak: { count: a.current_streak ?? 0, through: a.streak_last_computed_date ?? null }, current: describe(runOn(id, today())), head: describe(h) }
  }
  const range = (from, to) => Math.round((at(to) - at(from)) / DAY)
  const rows = (id, from, to) => Array.from({ length: range(from, to) + 1 }, (_, i) => {
    const day = shift(from, i)
    const run = runOn(id, day)
    const effective = cell(id, day)
    const workout = db.workouts.find(w => w.id === effective.workout_id && w.coach_id === athlete(id).coach_id)
    return {
      day, run_id: run?.id ?? null, ...effective,
      workout_name: day < today() || run?.covers_from > today() ? workout?.name ?? null : null,
      program_day: effective.program_day ?? null,
    }
  })
  const one = id => { if (!athlete(id)) throw new RunError('42501', 'PROGRAM_RUN_SCOPE') }
  const many = ids => {
    if (!Array.isArray(ids) || ids.length > 200 || new Set(ids).size !== ids.length) throw new RunError('22023', 'PROGRAM_RUN_INPUT')
    ids.forEach(one)
  }

  // What the migration does on the day it is applied.
  db.athletes.filter(a => a.active_program_id && a.program_started_on).forEach(a => {
    const p = program(a.active_program_id)
    s.runs.push({ id: `run-${++s.serial}`, athlete_id: a.id, coach_id: 'coach', program_id: p.id, program_name: p.name, duration_weeks: p.duration_weeks, starts_on: a.program_started_on, covers_from: a.program_started_on,
      recorded_on: a.program_started_on, first_week_on: monday(a.program_started_on), round_from: null, ends_on: normalEnd(a.program_started_on, p.duration_weeks), stops_on: null, frozen_through: null, ask: true, decision: null, version: 1, activated_at: null, closed_at: null, close_reason: null, days: new Map() })
  })

  return {
    state: s,
    configure(enabled) {
      if (enabled && !s.released) {
        s.runs.filter(r => !r.closed_at).forEach(r => {
          const end = normalEnd(r.starts_on, r.duration_weeks)
          Object.assign(r, { ends_on: range(today(), end) >= 7 ? end : null, recorded_on: least(r.recorded_on, today()), ask: true, version: r.version + 1 })
        })
        db.athletes.filter(a => a.active_program_id && !a.program_started_on).forEach(a => { add(a.id, program(a.active_program_id), today(), today(), 'ask_repeating'); project(a.id) })
        s.released = true
      }
      s.enabled = enabled
    },
    tick() {
      s.runs.filter(r => !r.closed_at && lastDay(r) && lastDay(r) < today()).forEach(r => close(r, lastDay(r), r.decision === 'finish' ? 'finished' : r.decision === 'next' ? 'replaced' : 'ended'))
      if (s.released) db.athletes.forEach(a => { if (of(a.id).length) project(a.id) })
    },
    /** A direct write to the athlete's program, as the app does today. */
    legacyAssign(id, programId, start) {
      const open = of(id).filter(r => !r.closed_at)
      if (!programId) { open.forEach(r => close(r, shift(today(), -1), r.covers_from > today() ? 'canceled' : 'unassigned')); return project(id) }
      if (open.some(r => r.covers_from > today() && r.starts_on !== athlete(id).program_started_on)) throw new RunError('23514', 'PROGRAM_RUN_QUEUE_FULL')
      const from = of(id).length ? greatest(start, today()) : start
      open.forEach(r => {
        if (s.released && from > today() && r.covers_from <= today()) Object.assign(r, { stops_on: least(r.stops_on, shift(from, -1)), ask: false, decision: 'next', version: r.version + 1 })
        else close(r, shift(today(), -1), r.covers_from > today() ? 'canceled' : r.program_id === programId ? 'shifted' : 'replaced')
      })
      add(id, program(programId), start, from, 'ask')
      project(id)
    },
    /** One coach decision: next (with programId, or a repeat) or finish. */
    choose(id, action, { programId, start } = {}) {
      const r = head(id)
      if (action === 'finish') {
        const end = r.ends_on || today()
        if (end < today()) { close(r, end, 'finished'); Object.assign(r, { close_reason: 'finished', ask: false, decision: 'finish' }) }
        else Object.assign(r, { stops_on: least(r.stops_on, end), ask: false, decision: 'finish' })
      } else {
        const next = greatest(r.ends_on && shift(r.ends_on, 1), shift(today(), (8 - isodow(today())) % 7))
        const from = start || next
        if (lastDay(r) && lastDay(r) < today()) close(r, lastDay(r), 'ended')
        Object.assign(r, { stops_on: least(r.stops_on, shift(from, -1)), ask: false, decision: 'next' })
        add(id, program(programId || r.program_id), from, from, 'ask')
      }
      project(id)
    },
    rpc: {
      get_athlete_program_runs: ({ p_athlete_id: id }) => { one(id); return { ...flags(), ...summary(id), runs: of(id).sort((a, b) => a.covers_from < b.covers_from ? -1 : 1).map(describe) } },
      get_athlete_program_schedule({ p_athlete_id: id, p_from, p_to }) {
        one(id)
        if (!(range(p_from, p_to) >= 0 && range(p_from, p_to) <= 899)) throw new RunError('22023', 'PROGRAM_RUN_RANGE')
        return rows(id, p_from, p_to).slice(0, 1000) // PostgREST's default cut-off, which says nothing about it
      },
      get_roster_program_runs: ({ p_athlete_ids: ids }) => { many(ids); return { ...flags(), athletes: ids.map(summary) } },
      get_roster_program_schedule({ p_athlete_ids: ids, p_from, p_to }) {
        many(ids)
        const days = range(p_from, p_to)
        if (!(days >= 0 && days <= 61) || (days + 1) * ids.length > 5000) throw new RunError('22023', 'PROGRAM_RUN_RANGE')
        return { ...flags(), rows: [...ids].sort().flatMap(id => rows(id, p_from, p_to).map(r => ({ athlete_id: id, ...r }))) }
      },
    },
  }
}
