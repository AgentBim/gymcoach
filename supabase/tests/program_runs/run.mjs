import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Run only on the RTX 3070 against a newly initialized disposable cluster.
// PGSERVICE, PGHOSTADDR, credentials and cloud project selectors are avoided.
const [port, ...optionalDraftMigrations] = process.argv.slice(2)
if (!/^[1-9]\d{3,4}$/.test(port ?? '') || Number(port) > 65535
  || process.env.CHALKUP_3070_DISPOSABLE !== 'yes') {
  throw new Error('Use the isolated RTX 3070 cluster and pass its loopback port. See README.md.')
}
const location = new URL('./', import.meta.url)
const root = new URL('../../../', location)
const migration = '20261229040000_program_runs.sql'
const env = { ...process.env, PGCONNECT_TIMEOUT: '4' }
for (const key of ['PGSERVICE', 'PGSERVICEFILE', 'PGHOSTADDR', 'PGPASSWORD', 'PGOPTIONS']) delete env[key]

const psql = (args, app = 'program-runs-validator') => spawn('psql', [
  '-X', '-w', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', 'chalkup_program_runs_test',
  '-v', 'ON_ERROR_STOP=1', ...args,
], { env: { ...env, PGAPPNAME: app } })

function start(args, app) {
  const child = psql(args, app)
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', value => { stdout += value })
  child.stderr.on('data', value => { stderr += value })
  const result = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
  return { child, result, output: () => stdout + stderr }
}

async function run(args, input) {
  const session = start(args)
  session.child.stdin.end(input)
  const { code, stdout, stderr } = await session.result
  if (code !== 0) throw new Error(stdout + stderr)
  return stdout.trim()
}

const read = path => readFile(new URL(path, root), 'utf8')
const pathOf = path => fileURLToPath(new URL(path, root))
const source = file => read(`supabase/migrations/${file}`)
function fn(sql, name) {
  const def = sql.match(new RegExp(`^create (?:or replace )?function public\\.${name}\\([\\s\\S]*?^\\$(?:function)?\\$;`, 'm'))?.[0]
  if (!def) throw new Error(`Fixture function missing: ${name}`)
  return def
}
function before(sql, marker) {
  const index = sql.indexOf(marker)
  if (index < 0) throw new Error(`Fixture marker missing: ${marker}`)
  return sql.slice(0, index)
}

async function baseline() {
  const [media, recursion, cleanup, overrides, options, messaging, completion, snapshots, moves, roster] = await Promise.all([
    read('scripts/media/fixtures/baseline.sql'),
    source('0006_fix_program_days_workout_assignments_rls_recursion.sql'),
    source('0009_lock_generated_workout_cleanup.sql'),
    source('0012_athlete_day_overrides.sql'), source('0013_program_save_options.sql'),
    source('0014_messaging.sql'), source('20261129222608_athlete_completion_snapshots.sql'),
    source('20261129225024_guard_completion_snapshot_inserts.sql'),
    source('20261227010000_repair_messaging_and_schedule_moves.sql'),
    source('20261227010100_atomic_coach_assignments.sql'),
  ])
  const cleanupReference = 'and not exists (select 1 from public.workout_assignments wa where wa.workout_id = w.id)'
  const cleanupBody = name => fn(cleanup, name).replace(cleanupReference,
    `${cleanupReference}\n     and not exists (select 1 from public.athlete_day_overrides o where o.workout_id = w.id)`)
  return [media, `
    create schema extensions;
    create function extensions.uuid_generate_v4() returns uuid language sql as $$ select gen_random_uuid() $$;
    grant usage on schema extensions to authenticated;
    alter table public.workouts add column archived_at timestamptz;
    alter table public.athletes alter column user_id set default null;
    revoke update on public.athletes from authenticated;
    grant update(active_program_id, program_started_on, current_streak) on public.athletes to authenticated;
    drop policy if exists "athletes can update own row" on public.athletes;
    alter table public.workout_feedback add column completion_snapshot jsonb, add column submission_id uuid;
    create unique index workout_feedback_athlete_submission_idx on public.workout_feedback(athlete_id, submission_id)
      where submission_id is not null;
  `, recursion, before(overrides, 'create or replace function public.submit_athlete_workout_feedback'),
  before(messaging, 'create or replace function public.send_coach_message'),
  before(moves, 'create function public.schedule_cell_for_date'), cleanupBody('save_program'), cleanupBody('delete_program'),
  fn(options, 'save_program_with_options'), fn(overrides, 'submit_athlete_workout_feedback'),
  fn(overrides, 'set_athlete_day_overrides'), fn(overrides, 'reset_athlete_day_overrides'),
  fn(messaging, 'create_schedule_request'), fn(moves, 'resolve_schedule_request'), fn(moves, 'schedule_cell_for_date'),
  fn(roster, 'assign_program_roster'), fn(completion, 'submit_athlete_workout_feedback_v2'), snapshots,
  `revoke execute on function public.submit_athlete_workout_feedback(uuid,text,integer,text,integer,date),
    public.submit_athlete_workout_feedback_v2(uuid,uuid,jsonb,text,integer,text,date) from public, anon;
   grant execute on function public.submit_athlete_workout_feedback(uuid,text,integer,text,integer,date),
    public.submit_athlete_workout_feedback_v2(uuid,uuid,jsonb,text,integer,text,date) to authenticated;`,
  ].join('\n')
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 80; i += 1) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(label)
}

async function race(name, firstSql, secondSql, winner, loser) {
  const auth = `set statement_timeout = '15s'; set role authenticated;
    select set_config('request.jwt.claim.sub', run_test.id(1)::text, false);`
  const first = start(['-qAt'], `program-runs-${name}-first`)
  let second
  try {
    first.child.stdin.write(`begin; ${auth}\n${firstSql};\n\\echo WINNER_HELD\n`)
    await waitFor(() => first.output().includes('WINNER_HELD'), `First transaction failed: ${first.output()}`)
    second = start(['-qAt'], `program-runs-${name}-second`)
    second.child.stdin.end(`${auth}\n${secondSql};\n`)
    await waitFor(async () => (await run(['-qAt', '-c', `
      select exists (select 1 from pg_stat_activity waiter, pg_stat_activity holder
      where waiter.application_name = 'program-runs-${name}-second' and holder.application_name = 'program-runs-${name}-first'
        and holder.pid = any(pg_blocking_pids(waiter.pid)))`])) === 't', 'Second transaction did not wait for the first')
    first.child.stdin.end('commit;\n')
    const a = await first.result
    const b = await second.result
    if (a.code !== 0 || !a.stdout.includes(winner) || (loser ? b.code === 0 || !b.stderr.includes(loser) : b.code !== 0)) {
      throw new Error(`Unexpected concurrent results\n${a.stdout}${a.stderr}\n${b.stdout}${b.stderr}`)
    }
    if (!loser && a.stdout.split('\n').find(s => s.startsWith('{')) !== b.stdout.split('\n').find(s => s.startsWith('{'))) {
      throw new Error('Retry returned a different response')
    }
  } finally {
    first.child.stdin.destroy()
    first.child.kill()
    second?.child.kill()
  }
}

if (await run(['-qAt', '-c', "select current_database() = 'chalkup_program_runs_test' and inet_server_addr() = '127.0.0.1'::inet and to_regclass('public.athletes') is null and to_regrole('authenticated') is null"]) !== 't') {
  throw new Error('The cluster must be empty and disposable')
}
await run(['-q', '-f', '-'], await baseline())
for (const file of optionalDraftMigrations) await run(['-q', '-f', file])
await run(['-q', '-f', pathOf('supabase/tests/program_runs/seed.sql')])
await run(['-q', '-f', pathOf(`supabase/migrations/${migration}`)])
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/contract.sql')]))

const commit = key => `select public.commit_program_run_choices(run_test.preview_id('${key}'))`
await race('stale', commit('winner'), commit('stale'), 'message_id', 'PROGRAM_RUN_STALE')
await race('retry', commit('retry'), commit('retry'), 'message_id')
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/verify_concurrency.sql')]))
await run(['-q', '-f', pathOf(`supabase/rollback/${migration}`)])
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/verify_undo.sql')]))
