import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { readAllRows } from '../src/lib/readAllRows.js'
import { shiftDateStr, todayLocal, walkBackwardStreak } from '../src/lib/streaks.js'

const db = new PGlite()
const read = name => readFile(new URL(name, import.meta.url), 'utf8')
const scalar = async (sql, values = []) => Object.values((await db.query(sql, values)).rows[0])[0]
const [coach, athlete, workout, exercise, prehab, otherAthlete] = Array.from({ length: 6 },
  (_, i) => `94000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)

try {
  await db.exec(await read('./media/fixtures/baseline.sql'))
  await db.query('insert into auth.users(id) values ($1)', [coach])
  await db.query("insert into public.coaches(id, full_name, email) values ($1, 'Coach', 'coach@example.test')", [coach])
  await db.query("insert into public.athletes(id, coach_id, full_name, notes) values ($1, $2, 'Athlete', 'Legacy note')", [athlete, coach])
  await db.query("insert into public.workouts(id, coach_id, name) values ($1, $2, 'Workout')", [workout, coach])
  await db.query("insert into public.exercises(id,name,description,muscle_group,difficulty,category) values ($1,'Exercise','Test','Legs','Easy','strength'), ($2,'Prep','Test','Legs','Easy','prehab')", [exercise, prehab])
  const originalRow = await scalar("insert into public.workout_exercises(workout_id,exercise_id,sets,reps,rest_seconds) values ($1,$2,3,10,30) returning id", [workout, exercise])
  await db.query("insert into public.workout_assignments(workout_id,athlete_id,coach_id,expires_at,revoked_at) values ($1,$2,$3,now()-interval '1 day',now())", [workout, athlete, coach])
  for (const file of [
    '0015_workout_save_rpcs.sql',
    '20261210060349_preserve_unchanged_workout_rows.sql',
    '20261213214316_protect_athlete_roster_and_notes.sql',
    '20261227010200_renew_legacy_workout_assignments.sql',
  ]) await db.exec('begin;\n' + await read('../supabase/migrations/' + file) + '\ncommit;')

  await db.exec('set role authenticated')
  await scalar("select set_config('request.jwt.claim.sub', $1, false)", [coach])
  const item = { exercise_id: exercise, position: 0, sets: 3, reps: 10, rest_seconds: 30 }
  await assert.rejects(scalar("select public.save_workout($1, 'Unsaved', false, $2, $3)", [
    workout, JSON.stringify([item]), JSON.stringify([{ ...item, exercise_id: otherAthlete }]),
  ]), /row-level security.*workout_prehab/)
  assert.equal(await scalar('select name from public.workouts where id = $1', [workout]), 'Workout')
  assert.equal(await scalar('select id from public.workout_exercises where workout_id = $1', [workout]), originalRow)
  assert.equal(await scalar("select public.save_workout($1, 'Renamed', false, $2)", [workout, JSON.stringify([item])]), workout)
  assert.equal(await scalar('select id from public.workout_exercises where workout_id = $1', [workout]), originalRow)

  assert.equal(await scalar('select notes from public.athlete_coach_notes where athlete_id=$1', [athlete]), 'Legacy note')
  assert.equal(await scalar("select public.save_coach_athlete_profile($1, 'Updated', null, null, 'Updated notes')", [athlete]), athlete)
  assert.equal(await scalar('select notes from public.athlete_coach_notes where athlete_id=$1', [athlete]), 'Updated notes')
  await assert.rejects(scalar("select public.save_coach_athlete_profile($1, 'Unknown', null, null, null)", [otherAthlete]), /Athlete not found/)

  const token = await scalar('select assignment_token from public.workout_assignments where athlete_id=$1', [athlete])
  const renewed = await scalar('select assignment_token from public.renew_workout_assignments($1,$2)', [workout, [athlete]])
  assert.notEqual(renewed, token)
  assert.equal(await scalar('select expires_at > now() and revoked_at is null from public.workout_assignments where athlete_id=$1', [athlete]), true)
  assert.equal(await scalar('select assignment_token from public.renew_workout_assignments($1,$2)', [workout, [athlete]]), renewed)
  await assert.rejects(scalar('select assignment_token from public.renew_workout_assignments($1,$2)', [workout, [athlete, otherAthlete]]), /athlete is unavailable/)

  const yesterday = shiftDateStr(todayLocal(), -1)
  assert.equal(walkBackwardStreak(todayLocal(), new Set([yesterday]), () => ({ due: true })), 1)
  await assert.rejects(readAllRows(() => ({ range: () => Promise.resolve({ error: { message: 'Offline' } }) })), /Offline/)
  console.log('PASS legacy workout rollback, roster and notes, assignment renewal and streak inputs')
} finally {
  await db.close()
}
