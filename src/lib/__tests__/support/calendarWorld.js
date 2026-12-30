// A small coach's world on an in-memory server that follows the program-run
// contract, for tests that run the app's real loading code.
import { createRuns, shift } from './programRuns'

export { shift }
export const MISSING = { code: 'PGRST202', message: 'Could not find the function in the schema cache' }
export const OFFLINE = { code: '', message: 'TypeError: Failed to fetch' }

export function createWorld({ today, programs = [], athletes = [], overrides = [], logs = [] }) {
  const world = { today, installed: true, fail: null, hiddenWorkouts: new Set(), calls: [] }
  const workout = id => ({ id, name: `Workout ${id}`, archived_at: null, workout_exercises: [{ id: `${id}-x` }], workout_prehab: [] })
  const db = world.db = {
    programs: programs.map(({ cells, ...p }) => ({ coach_id: 'coach', name: `Program ${p.id}`, ...p })),
    program_days: programs.flatMap(p => p.cells.map((c, i) => ({ id: `${p.id}-${i}`, program_id: p.id, day_type: 'training', notes: null, ...c }))),
    athletes: athletes.map(a => ({ coach_id: 'coach', user_id: `login-${a.id}`, full_name: `Athlete ${a.id}`, active_program_id: null, program_started_on: null, current_streak: 0, streak_last_computed_date: null, ...a })),
    athlete_day_overrides: overrides.map((o, i) => ({ id: `o${i}`, day_type: 'training', notes: null, ...o })),
    workout_feedback: [], messages: [], workout_assignments: [], schedule_requests: [], thread_state: [], workouts: [],
  }
  world.log = (athlete_id, completed_date) => db.workout_feedback.push({ id: `f${db.workout_feedback.length}`, athlete_id, completed_date, workout_id: 'w', submitted_at: `${completed_date}T18:00:00Z`, workouts: { id: 'w', name: 'Workout w' } })
  logs.forEach(([id, date]) => world.log(id, date))
  const scheduled = new Set([...db.program_days, ...db.athlete_day_overrides].map(row => row.workout_id).filter(Boolean))
  db.workouts = [...scheduled].map(id => ({ ...workout(id), coach_id: 'coach' }))
  world.runs = createRuns(db, () => world.today)

  const joined = (table, row) => {
    const program = id => db.programs.find(p => p.id === id) || null
    if (table === 'program_days' || table === 'athlete_day_overrides') return { ...row, workouts: row.workout_id ? workout(row.workout_id) : null, programs: program(row.program_id) }
    if (table === 'athletes') return { ...row, programs: program(row.active_program_id) }
    return row
  }
  const reply = (name, args, run) => {
    let signal
    const answer = async () => {
      world.calls.push([name, args])
      const error = world.fail?.(name, args)
      if (error) return { data: null, error }
      if (signal?.aborted) return { data: null, error: OFFLINE }
      try { return { data: structuredClone(run()), error: null } } catch (e) { return { data: null, error: { code: e.code || 'XX000', message: e.message } } }
    }
    const query = { abortSignal: s => { signal = s; return query }, then: (yes, no) => Promise.resolve().then(answer).then(yes, no) }
    return query
  }
  world.client = {
    auth: { getSession: async () => ({ data: { session: {} } }) },
    rpc: (name, args) => reply(name, args, () => {
      if (name === 'athlete_coach_name') return 'Coach'
      if (!world.installed || !world.runs.rpc[name]) throw Object.assign(new Error(MISSING.message), MISSING)
      return world.runs.rpc[name](args)
    }),
    from(table) {
      const tests = []
      let one = false, range = null
      const query = reply(table, null, () => {
        let rows = table === 'workouts' ? tests.length ? [...new Set(tests.flatMap(t => t.ids || []))].filter(id => !world.hiddenWorkouts.has(id)).map(workout) : [] : db[table].filter(r => tests.every(t => t(r))).map(r => joined(table, r))
        if (range) rows = rows.slice(range[0], range[1] + 1)
        return one ? rows[0] ?? null : rows
      })
      const where = test => { tests.push(test); return query }
      return Object.assign(query, {
        select: () => query, order: () => query, is: () => query, or: () => query, not: () => query,
        eq: (col, v) => where(Object.assign(r => !(col in r) || r[col] === v, col === 'id' && { ids: [v] })),
        in: (col, v) => where(Object.assign(r => v.includes(r[col]), { ids: v })),
        gte: (col, v) => where(r => r[col] >= v), gt: () => query,
        range: (a, b) => { range = [a, b]; return query },
        maybeSingle: () => { one = true; return query }, single: () => { one = true; return query },
      })
    },
  }
  return world
}
