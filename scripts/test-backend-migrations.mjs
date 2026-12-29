import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const read = path => readFile(new URL(path, import.meta.url), 'utf8')
const migrations = new URL('../supabase/migrations/', import.meta.url)
const scalar = async (sql, values = []) => Object.values((await db.query(sql, values)).rows[0])[0]
const [coach, athleteUser, athlete, secondAthlete, program, otherProgram, workout] =
  Array.from({ length: 7 }, (_, i) => `82000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)
async function login(id) {
  await db.exec('reset role; set role authenticated')
  await scalar("select set_config('request.jwt.claim.sub', $1, false)", [id])
}

try {
  await db.exec(await read('./media/fixtures/baseline.sql'))
  // The inspected fixture already includes 0001's policy state; replay those
  // policies from source. PGlite models Supabase auth and the cron entrypoint.
  const first = await read('../supabase/migrations/0001_athlete_streaks.sql')
  for (const [, policy, table] of first.matchAll(/create policy ("[^"]+")\s+on (public\.\w+)/gi)) {
    await db.exec(`drop policy if exists ${policy} on ${table}`)
  }
  await db.exec(`
    alter table public.workouts drop column program_generated, drop column source_program_id;
    alter table auth.users add column email text, add column raw_app_meta_data jsonb,
      add column raw_user_meta_data jsonb, add column email_confirmed_at timestamptz,
      add column created_at timestamptz default now();
    create schema extensions;
    create function extensions.uuid_generate_v4() returns uuid language sql as $$ select gen_random_uuid() $$;
    grant usage on schema extensions to authenticated;
    create schema cron;
    create function cron.schedule(text, text, text) returns bigint language sql as $$ select 1::bigint $$;
  `)
  for (const filename of (await readdir(migrations)).filter(file => file.endsWith('.sql')).sort()) {
    let sql = await readFile(new URL(filename, migrations), 'utf8')
    if (filename.startsWith('0002_')) sql = sql.replace('create extension if not exists pg_cron with schema extensions;', '')
    try {
      if (filename === '20261229030000_restrict_public_table_truncate.sql') {
        // Hosted Supabase supplies these ACLs outside the migration history.
        // The older replay fixture already grants the other reviewed table privileges.
        await db.exec(`
          create role supabase_admin;
          grant truncate on table public.athlete_day_overrides, public.messages,
            public.schedule_requests, public.thread_state to anon, authenticated;
          alter default privileges for role postgres in schema public
            grant truncate, references, trigger, maintain on tables to anon, authenticated;
          alter default privileges for role supabase_admin in schema public
            grant all privileges on tables to anon, authenticated;
        `)
      }
      await db.exec('begin;\n' + sql + '\ncommit;')
    } catch (error) {
      throw new Error(`Migration failed: ${filename}: ${error.message}`)
    }
    if (filename.startsWith('0014_')) {
      await db.query('insert into auth.users(id) values ($1), ($2)', [coach, athleteUser])
      await db.query("insert into public.coaches(id, full_name, email) values ($1, 'Coach', 'coach@example.test')", [coach])
      await db.query("insert into public.athletes(id, coach_id, user_id, full_name) values ($1, $2, $3, 'First'), ($4, $2, null, 'Second')", [athlete, coach, athleteUser, secondAthlete])
      await login(athleteUser)
      await scalar("select public.send_athlete_message('Existing message')")
      await db.exec('reset role')
      // Simulate a previously recorded install with a locally altered policy.
      await db.exec('alter policy "athletes manage own thread state" on public.thread_state with check (false)')
    }
  }

  await login(athleteUser)
  await scalar('select public.mark_thread_read()')
  assert.equal(await scalar('select count(*)::int from public.messages'), 1)
  const request = await scalar('select public.create_schedule_request(current_date, current_date + 1)')
  await login(coach)
  await db.query("insert into public.programs(id, coach_id, name) values ($1, $3, 'Plan'), ($2, $3, 'Other plan')", [program, otherProgram, coach])
  await db.query("insert into public.workouts(id, coach_id, name) values ($1, $2, 'Workout')", [workout, coach])
  await assert.rejects(scalar("select public.resolve_schedule_request($1, 'approve', null)", [request]), /source workout/)
  assert.equal(await scalar('select status from public.schedule_requests where id = $1', [request]), 'pending')
  assert.equal(await scalar('select count(*)::int from public.athlete_day_overrides'), 0)
  await db.query("update public.athletes set active_program_id = $1, program_started_on = current_date where id = $2", [program, athlete])
  await db.query("insert into public.program_days(program_id, day_of_week, workout_id, notes) values ($1, extract(isodow from current_date)::int - 1, $2, 'Keep this note')", [program, workout])
  await db.query("insert into public.athlete_day_overrides(athlete_id, coach_id, date, day_type, workout_id) values ($1, $2, current_date + 1, 'recovery', $3)", [athlete, coach, workout])
  await assert.rejects(scalar("select public.resolve_schedule_request($1, 'approve', $2)", [request, workout]), /destination already/)
  await db.query("delete from public.athlete_day_overrides where athlete_id = $1", [athlete])
  await scalar("select public.resolve_schedule_request($1, 'approve', $2)", [request, workout])
  assert.equal(await scalar("select notes from public.athlete_day_overrides where athlete_id = $1 and date = current_date + 1", [athlete]), 'Keep this note')
  assert.equal(await scalar("select day_type from public.athlete_day_overrides where athlete_id = $1 and date = current_date", [athlete]), 'rest')

  await scalar('select public.assign_workout_roster($1, $2)', [workout, [athlete]])
  const assignmentId = await scalar('select id from public.workout_assignments where athlete_id = $1', [athlete])
  await db.query("update public.workout_assignments set expires_at = now() - interval '1 day' where athlete_id = $1", [athlete])
  const oldToken = await scalar('select assignment_token from public.workout_assignments where athlete_id = $1', [athlete])
  await scalar('select public.assign_workout_roster($1, $2, $3, $4)', [workout, [athlete], [], []])
  assert.equal(await scalar('select expires_at > now() from public.workout_assignments where athlete_id = $1', [athlete]), true)
  const newToken = await scalar('select assignment_token from public.workout_assignments where athlete_id = $1', [athlete])
  assert.notEqual(newToken, oldToken)
  assert.equal(await scalar('select id from public.workout_assignments where athlete_id = $1', [athlete]), assignmentId)
  await scalar('select public.assign_workout_roster($1, $2)', [workout, [athlete]])
  assert.equal(await scalar('select assignment_token from public.workout_assignments where athlete_id = $1', [athlete]), newToken)
  await assert.rejects(scalar('select public.assign_workout_roster($1, $2, $3, $4)', [workout, [secondAthlete], [], []]), /assignments changed/)
  assert.equal(await scalar('select count(*)::int from public.workout_assignments'), 1)
  await scalar('select public.assign_workout_roster($1, $2, $3, $4)', [workout, [], [athlete], [athlete]])
  assert.equal(await scalar('select revoked_at is not null from public.workout_assignments'), true)

  await assert.rejects(scalar('select public.assign_program_roster($1, current_date, $2)', [otherProgram,
    JSON.stringify([
      { id: athlete, previous_program: program, previous_start: await scalar('select current_date::text'), assigned: true },
      { id: secondAthlete, previous_program: program, assigned: true },
    ]),
  ]), /assignment changed/)
  assert.equal(await scalar('select active_program_id from public.athletes where id = $1', [athlete]), program)

  const exercise = await scalar("insert into public.exercises(coach_id,name,description,muscle_group,difficulty,is_custom) values ($1,'Exercise','Test exercise','Legs','Easy',true) returning id", [coach])
  const row = await scalar("insert into public.workout_exercises(workout_id,exercise_id,position,sets,reps,rest_seconds) values ($1,$2,0,3,10,30) returning id", [workout, exercise])
  const item = { exercise_id: exercise, position: 0, sets: 3, reps: 10, rest_seconds: 30 }
  await assert.rejects(scalar("select public.save_workout($1, 'Unsaved name', false, $2, $3)", [
    workout, JSON.stringify([item]), JSON.stringify([{ ...item, exercise_id: secondAthlete }]),
  ]), /row-level security.*workout_prehab/)
  assert.equal(await scalar('select name from public.workouts where id = $1', [workout]), 'Workout')
  assert.equal(await scalar('select id from public.workout_exercises where workout_id = $1', [workout]), row)

  await db.exec("reset role; alter table public.athlete_coach_notes add constraint notes_test_length check (length(notes) <= 10)")
  await login(coach)
  await assert.rejects(scalar("select public.save_coach_athlete_profile($1, 'Unsaved name', null, null, 'This note is too long')", [athlete]), /notes_test_length/)
  assert.equal(await scalar('select full_name from public.athletes where id = $1', [athlete]), 'First')
  console.log('PASS ordered migrations, recorded messaging repair, athlete messaging, schedule moves, assignment concurrency checks and workout/profile rollback')
} finally {
  await db.close()
}
