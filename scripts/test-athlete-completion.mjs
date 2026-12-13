import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { runItems, runPrescriptionSignature, runTotals } from '../src/lib/runState.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const db = new PGlite()
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const coach = id(1), otherCoach = id(2), user = id(3), otherUser = id(4), athlete = id(5), otherAthlete = id(6)
const workout = id(7), otherWorkout = id(8), exercise = id(9), warmup = id(10), mainRow = id(11), preRow = id(12), assignment = id(13), program = id(14)
const submission = id(20)
let checks = 0
async function check(label, fn) { await fn(); checks++; console.log('PASS ' + label) }
async function query(sql, args = []) { return (await db.query(sql, args)).rows }
async function scalar(sql, args = []) { return Object.values((await query(sql, args))[0])[0] }
async function asRole(role, uid = '') {
  await db.exec(`reset role; set role ${role};`)
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid])
}
async function denied(fn, pattern) {
  await assert.rejects(fn, pattern)
}
const completion = { version: 1, items: [
  { group: 'prehab', row_id: preRow, exercise_id: warmup, prescribed_sets: 1, completed_sets: 1, reps: 6, duration_seconds: null, rest_seconds: 20 },
  { group: 'main', row_id: mainRow, exercise_id: exercise, prescribed_sets: 3, completed_sets: 2, reps: 10, duration_seconds: null, rest_seconds: 30 },
] }
const send = (snapshot = completion, sid = submission, wid = workout, date = null, note = 'Partial work') => scalar(
  'select public.submit_athlete_workout_feedback_v2($1::uuid,$2::uuid,$3::jsonb,$4::text,$5::integer,$6::text,$7::date)',
  [wid, sid, JSON.stringify(snapshot), 'good', 4, note, date])

try {
  await db.exec(await readFile(path.join(repo, 'scripts/media/fixtures/baseline.sql'), 'utf8'))
  await db.exec(`create schema extensions; create function extensions.uuid_generate_v4() returns uuid language sql as $$ select gen_random_uuid() $$;`)
  await db.exec(await readFile(path.join(repo, 'supabase/migrations/0012_athlete_day_overrides.sql'), 'utf8'))
  await db.exec(`insert into auth.users(id) values ('${coach}'),('${otherCoach}'),('${user}'),('${otherUser}');
    insert into public.coaches(id,full_name,email) values ('${coach}','Coach','coach@example.test'),('${otherCoach}','Other','other@example.test');
    insert into public.athletes(id,coach_id,full_name,user_id) values ('${athlete}','${coach}','Test athlete','${user}'),('${otherAthlete}','${otherCoach}','Other athlete','${otherUser}');
    insert into public.workouts(id,coach_id,name,share_token) values ('${workout}','${coach}','Original workout','original-token'),('${otherWorkout}','${otherCoach}','Private workout','other-token');
    insert into public.exercises(id,name,description,muscle_group,difficulty) values ('${exercise}','Glute Bridge','Bridge.','Legs','Easy'),('${warmup}','Cat–Cow','Warmup.','Core','Easy');
    insert into public.workout_exercises(id,workout_id,exercise_id,sets,reps,rest_seconds) values ('${mainRow}','${workout}','${exercise}',3,10,30);
    insert into public.workout_prehab(id,workout_id,exercise_id,sets,reps,rest_seconds) values ('${preRow}','${workout}','${warmup}',1,6,20);
    insert into public.workout_assignments(id,workout_id,athlete_id,coach_id,assignment_token) values ('${assignment}','${workout}','${athlete}','${coach}','synthetic-assignment');`)
  const migration = (await readdir(path.join(repo, 'supabase/migrations'))).find(name => name.endsWith('_athlete_completion_snapshots.sql'))
  await check('additive migration applies without replacing the legacy feedback RPC', async () => {
    await db.exec(await readFile(path.join(repo, 'supabase/migrations', migration), 'utf8'))
    const guard = (await readdir(path.join(repo, 'supabase/migrations'))).find(name => name.endsWith('_guard_completion_snapshot_inserts.sql'))
    await db.exec(await readFile(path.join(repo, 'supabase/migrations', guard), 'utf8'))
    assert.equal(await scalar("select count(*)::int from pg_proc where proname in ('submit_athlete_workout_feedback','submit_athlete_workout_feedback_v2')"), 2)
    assert.equal(await scalar("select prosecdef from pg_proc where proname='submit_athlete_workout_feedback_v2'"), false)
  })
  const mainPrescription = [{ exercise_id: exercise, position: '0', sets: 3, reps: 10, duration_seconds: '', rest_seconds: 30 }]
  const prehabPrescription = [{ exercise_id: warmup, position: 0, sets: 1, reps: 6, duration_seconds: null, rest_seconds: 20 }]
  const save = (name, isAi, main = mainPrescription, prehab = prehabPrescription) => scalar(
    'select public.save_workout($1::uuid,$2,$3,$4::jsonb,$5::jsonb)',
    [workout, name, isAi, JSON.stringify(main), JSON.stringify(prehab)])
  async function savedItems() {
    const sql = table => query(`select id, exercise_id, sets, reps, duration_seconds, rest_seconds from public.${table} where workout_id=$1 order by position`, [workout])
    return runItems(await sql('workout_exercises'), await sql('workout_prehab'))
  }
  await check('renaming or changing workout metadata keeps in-progress set tracking and submission valid', async () => {
    const migrations = path.join(repo, 'supabase/migrations')
    await db.exec(await readFile(path.join(migrations, '0015_workout_save_rpcs.sql'), 'utf8'))
    const preserve = (await readdir(migrations)).find(name => name.endsWith('_preserve_unchanged_workout_rows.sql'))
    await db.exec(await readFile(path.join(migrations, preserve), 'utf8'))
    await asRole('authenticated', coach)
    const before = await savedItems()
    const draft = { ['p' + preRow]: 1, ['e' + mainRow]: 2 }
    assert.equal(await save('Renamed during training', true), workout)
    assert.equal(await scalar('select name from public.workouts where id=$1', [workout]), 'Renamed during training')
    assert.equal(await scalar('select is_ai_generated from public.workouts where id=$1', [workout]), true)
    const after = await savedItems()
    assert.equal(runPrescriptionSignature(after), runPrescriptionSignature(before))
    assert.deepEqual(after.map(row => row.rowId), [preRow, mainRow])
    assert.equal(runTotals(after, draft).doneSets, 3)

    // The next check submits the paused workout's original ordered row IDs.
    assert.equal(await save('Original workout', false), workout)
  })
  await check('anonymous, unlinked coach and unrelated athlete cannot submit or access another workout', async () => {
    await asRole('anon')
    await denied(() => send(), /permission denied/)
    await asRole('authenticated', coach)
    await denied(() => send(), /No athlete profile/)
    await asRole('authenticated', otherUser)
    await denied(() => send(), /no longer available/)
    await asRole('authenticated', user)
    await denied(() => send(completion, id(21), otherWorkout), /no longer available/)
  })
  await check('incomplete, duplicate, stale or fabricated prescriptions are rejected', async () => {
    for (const altered of [
      { ...completion, items: completion.items.slice(1) },
      { ...completion, items: [completion.items[0], completion.items[0]] },
      { ...completion, items: [...completion.items, completion.items[0]] },
      { ...completion, items: completion.items.map(item => ({ ...item, prescribed_sets: item.prescribed_sets + 1 })) },
      { ...completion, items: completion.items.map(item => ({ ...item, reps: 99 })) },
      { ...completion, items: completion.items.map(item => ({ ...item, exercise_id: id(99) })) },
    ]) await denied(() => send(altered), /prescription changed/)
    for (const completed_sets of [-1, 1.5, 4, '1', null]) {
      const invalid = structuredClone(completion)
      invalid.items[1].completed_sets = completed_sets
      await denied(() => send(invalid), /Invalid completed set count/)
    }
    await denied(() => send({ version: 2, items: [] }), /Invalid completion record/)
    await denied(() => send({ ...completion, version: '1' }), /Invalid completion record/)
    await denied(() => send(completion, submission, workout, null, 'x'.repeat(1001)), /too long/)
    await denied(() => db.query('insert into public.workout_feedback(workout_id,athlete_id,completion_snapshot) values ($1,$2,$3::jsonb)', [workout, athlete, '{}']), /row-level security/)
    assert.equal(await scalar('select count(*)::int from public.workout_feedback'), 0)
  })
  let feedbackId
  let canonical
  await check('partial completion stores prehab and main sets with canonical labels and legacy aggregates', async () => {
    const input = structuredClone(completion)
    input.items[0].name = 'Invented label'
    feedbackId = await send(input)
    const saved = (await query('select * from public.workout_feedback where id=$1', [feedbackId]))[0]
    canonical = saved.completion_snapshot
    assert.equal(saved.exercises_completed, 0)
    assert.equal(saved.exercises_total, 1)
    assert.equal(saved.completion_snapshot.version, 1)
    assert.match(saved.completion_snapshot.prescription_version, /^[a-f0-9]{32}$/)
    assert.deepEqual(saved.completion_snapshot.items.map(item => [item.name, item.completed_sets, item.prescribed_sets]), [['Cat–Cow', 1, 1], ['Glute Bridge', 2, 3]])
    assert.equal(saved.completion_snapshot.workout_name, 'Original workout')
  })
  await check('direct Data API inserts cannot forge canonical snapshot names, doses, counts or roster', async () => {
    const forged = []
    for (const [field, value] of [['name', 'Fabricated label'], ['reps', 99], ['prescribed_sets', 99], ['completed_sets', 99]]) {
      const snapshot = structuredClone(canonical)
      snapshot.items[0][field] = value
      forged.push(snapshot)
    }
    forged.push({ ...canonical, items: canonical.items.slice(1) })
    forged.push({ ...canonical, items: [canonical.items[0], canonical.items[0]] })
    forged.push({ ...canonical, prescription_version: 'invented' })
    forged.push({ ...canonical, workout_name: 'Invented workout' })
    for (const snapshot of forged) {
      await denied(() => db.query('insert into public.workout_feedback(workout_id,athlete_id,exercises_completed,exercises_total,completion_snapshot) values($1,$2,0,1,$3::jsonb)', [workout, athlete, JSON.stringify(snapshot)]), /row-level security/)
    }
    await denied(() => db.query('insert into public.workout_feedback(workout_id,athlete_id,exercises_completed,exercises_total,completion_snapshot) values($1,$2,1,1,$3::jsonb)', [workout, athlete, JSON.stringify(canonical)]), /row-level security/)
    assert.equal(await scalar('select count(*)::int from public.workout_feedback'), 1)
  })
  await check('retries return the original completion, including after a coach edits the prescription', async () => {
    assert.equal(await send(), feedbackId)
    await asRole('authenticated', coach)
    await db.query('update public.workout_exercises set sets=4 where id=$1', [mainRow])
    await asRole('postgres')
    await db.query("update public.exercises set name='Edited Bridge' where id=$1", [exercise])
    await asRole('authenticated', user)
    assert.equal(await send(), feedbackId)
    assert.equal(await scalar('select count(*)::int from public.workout_feedback'), 1)
    assert.equal(await scalar("select completion_snapshot->'items'->1->>'name' from public.workout_feedback where id=$1", [feedbackId]), 'Glute Bridge')
    await denied(() => send(completion, id(22)), /prescription changed/)
    await denied(() => send(completion, submission, workout, '2000-01-01'), /another workout or date/)
    await asRole('postgres')
    await db.query('update public.workout_exercises set sets=3 where id=$1', [mainRow])
    await asRole('authenticated', user)
  })
  await check('coach and athlete can read their snapshot while other accounts remain isolated', async () => {
    for (const uid of [coach, user]) {
      await asRole('authenticated', uid)
      assert.equal(await scalar('select count(*)::int from public.workout_feedback where completion_snapshot is not null'), 1)
    }
    for (const uid of [otherCoach, otherUser]) {
      await asRole('authenticated', uid)
      assert.equal(await scalar('select count(*)::int from public.workout_feedback'), 0)
    }
  })
  await check('revoked and expired assignments cannot authorize new completion records', async () => {
    await asRole('postgres')
    await db.query('update public.workout_assignments set revoked_at=now() where id=$1', [assignment])
    await asRole('authenticated', user)
    await denied(() => send(completion, id(23)), /no longer available/)
    await asRole('postgres')
    await db.query("update public.workout_assignments set revoked_at=null,expires_at=now()-interval '1 day' where id=$1", [assignment])
    await asRole('authenticated', user)
    await denied(() => send(completion, id(23)), /no longer available/)
  })
  await check('active program and personal override visibility still authorize completion', async () => {
    await asRole('postgres')
    await db.exec(`insert into public.programs(id,coach_id,name) values ('${program}','${coach}','Test program');
      update public.athletes set active_program_id='${program}' where id='${athlete}';
      insert into public.program_days(program_id,week_number,day_of_week,workout_id) values ('${program}',1,1,'${workout}');`)
    await asRole('authenticated', user)
    assert.ok(await send(completion, id(24)))
    await asRole('postgres')
    await db.exec(`update public.athletes set active_program_id=null where id='${athlete}';
      insert into public.athlete_day_overrides(athlete_id,coach_id,date,day_type,workout_id) values ('${athlete}','${coach}',current_date,'training','${workout}');`)
    await asRole('authenticated', user)
    assert.ok(await send(completion, id(25)))
  })
  await check('legacy aggregate-only clients keep working with a null snapshot', async () => {
    const legacyId = await scalar('select public.submit_athlete_workout_feedback($1::uuid,p_exercises_completed=>1)', [workout])
    const legacy = (await query('select exercises_completed,completion_snapshot,submission_id from public.workout_feedback where id=$1', [legacyId]))[0]
    assert.deepEqual(legacy, { exercises_completed: 1, completion_snapshot: null, submission_id: null })
  })
  await check('a real assignment prescription change retains the existing restart behavior', async () => {
    await asRole('authenticated', coach)
    const before = await savedItems()
    assert.equal(await save('Revised session', false, [{ ...mainPrescription[0], sets: 4 }]), workout)
    const after = await savedItems()
    assert.notEqual(runPrescriptionSignature(after), runPrescriptionSignature(before))
    assert.equal(after.find(row => row.group === 'Main').sets, 4)
    await asRole('authenticated', user)
    await denied(() => send(completion, id(27)), /prescription changed/)
    assert.equal(await send(completion, submission), feedbackId)
  })
  await check('renewing an expired standalone assignment keeps history and rotates its share token', async () => {
    await asRole('postgres')
    // The minimal completion baseline predates the workout archive column used on live main.
    await db.exec('alter table public.workouts add column if not exists archived_at timestamptz')
    const migration = (await readdir(path.join(repo, 'supabase/migrations'))).find(name => name.endsWith('_assign_standalone_workout.sql'))
    await db.exec(await readFile(path.join(repo, 'supabase/migrations', migration), 'utf8'))
    const readAssignment = async () => (await query(
      'select id, assignment_token, expires_at, revoked_at, expires_at > now() as active from public.workout_assignments where workout_id=$1 and athlete_id=$2',
      [workout, athlete],
    ))[0]
    await db.query("update public.workout_assignments set expires_at=now()-interval '1 day' where id=$1", [assignment])
    const before = await readAssignment()
    assert.equal(before.active, false)
    await asRole('authenticated', coach)
    const assign = () => query('select public.assign_standalone_workout($1::uuid,$2::uuid[])', [workout, [athlete]])
    await assign()
    const renewed = await readAssignment()
    assert.equal(renewed.id, assignment)
    assert.equal(renewed.active, true)
    assert.equal(renewed.revoked_at, null)
    assert.match(renewed.assignment_token, /^[a-f0-9]{64}$/)
    assert.notEqual(renewed.assignment_token, before.assignment_token)
    assert.equal(await scalar('select count(*)::int from public.workout_assignments where assignment_token=$1', [before.assignment_token]), 0)
    await assign()
    assert.deepEqual(await readAssignment(), renewed)
    assert.equal(await scalar('select count(*)::int from public.workout_feedback where id=$1', [feedbackId]), 1)

    // An explicit new assignment after revocation likewise gets a fresh link.
    await db.query('update public.workout_assignments set revoked_at=now() where id=$1', [assignment])
    await assign()
    const reassigned = await readAssignment()
    assert.equal(reassigned.id, assignment)
    assert.equal(reassigned.revoked_at, null)
    assert.notEqual(reassigned.assignment_token, renewed.assignment_token)
  })
  console.log(`Verified ${checks} completion contract checks with real Postgres execution and RLS.`)
} finally {
  await db.close()
}
