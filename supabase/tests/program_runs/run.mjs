import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Run only on the RTX 3070 against a newly initialized disposable cluster.
// PGSERVICE, PGHOSTADDR, credentials and cloud project selectors are avoided.
const [port, ...draftFiles] = process.argv.slice(2)
const availabilityUndo = draftFiles.find(file => file.startsWith('--availability-undo='))?.slice('--availability-undo='.length)
const shareUndo = draftFiles.find(file => file.startsWith('--share-undo='))?.slice('--share-undo='.length)
const optionalDraftMigrations = draftFiles.filter(file => !file.startsWith('--availability-undo=') && !file.startsWith('--share-undo='))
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
  '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', ...args,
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
  const [media, recursion, cleanup, overrides, options, messaging, completion, snapshots, moves, roster, archive, bulk, workoutSave] = await Promise.all([
    read('scripts/media/fixtures/baseline.sql'),
    source('0006_fix_program_days_workout_assignments_rls_recursion.sql'),
    source('0009_lock_generated_workout_cleanup.sql'),
    source('0012_athlete_day_overrides.sql'), source('0013_program_save_options.sql'),
    source('0014_messaging.sql'), source('20261129222608_athlete_completion_snapshots.sql'),
    source('20261129225024_guard_completion_snapshot_inserts.sql'),
    source('20261227010000_repair_messaging_and_schedule_moves.sql'),
    source('20261227010100_atomic_coach_assignments.sql'), source('0011_plan_actions.sql'),
    source('0010_bulk_delete.sql'), source('20261210060349_preserve_unchanged_workout_rows.sql'),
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
    create unique index workout_feedback_assignment_once_key on public.workout_feedback(assignment_id)
      where assignment_id is not null;
  `, recursion, before(overrides, 'create or replace function public.submit_athlete_workout_feedback'),
  before(messaging, 'create or replace function public.send_coach_message'),
  before(moves, 'create function public.schedule_cell_for_date'), cleanupBody('save_program'), cleanupBody('delete_program'),
  fn(options, 'save_program_with_options'), fn(overrides, 'submit_athlete_workout_feedback'),
  fn(overrides, 'set_athlete_day_overrides'), fn(overrides, 'reset_athlete_day_overrides'),
  fn(messaging, 'create_schedule_request'), fn(moves, 'resolve_schedule_request'), fn(moves, 'schedule_cell_for_date'),
  fn(roster, 'assign_program_roster'), fn(roster, 'assign_workout_roster'), fn(archive, 'archive_workouts'),
  fn(bulk, 'delete_workouts'), fn(workoutSave, 'save_workout'), fn(completion, 'submit_athlete_workout_feedback_v2'), snapshots,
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

async function race(name, firstSql, secondSql, winner, loser, {
  firstActor = 1, secondActor = 1, secondOutput, sameReceipt = false, holdForTimeout = false,
} = {}) {
  const auth = actor => `set statement_timeout = '15s'; set role authenticated;
    select set_config('request.jwt.claim.sub', run_test.id(${actor})::text, false);`
  const first = start(['-qAt'], `program-runs-${name}-first`)
  let second
  try {
    first.child.stdin.write(`begin; ${auth(firstActor)}\n${firstSql};\n\\echo WINNER_HELD\n`)
    await waitFor(() => first.output().includes('WINNER_HELD'), `First transaction failed: ${first.output()}`)
    second = start(['-qAt'], `program-runs-${name}-second`)
    second.child.stdin.end(`${auth(secondActor)}\n${secondSql};\n`)
    await waitFor(async () => (await run(['-qAt', '-c', `
      select exists (select 1 from pg_stat_activity waiter, pg_stat_activity holder
      where waiter.application_name = 'program-runs-${name}-second' and holder.application_name = 'program-runs-${name}-first'
        and waiter.wait_event = 'advisory' and holder.pid = any(pg_blocking_pids(waiter.pid)))`])) === 't',
      `Second transaction did not wait for the advisory lock: ${name}`)
    if (holdForTimeout) await second.result
    first.child.stdin.end('commit;\n')
    const a = await first.result
    const b = await second.result
    if (a.code !== 0 || !a.stdout.includes(winner) || (loser ? b.code === 0 || !b.stderr.includes(loser) : b.code !== 0)) {
      throw new Error(`Unexpected concurrent results\n${a.stdout}${a.stderr}\n${b.stdout}${b.stderr}`)
    }
    if (secondOutput && !b.stdout.includes(secondOutput)) throw new Error(b.stdout + b.stderr)
    if (sameReceipt && a.stdout.split('\n').find(s => s.startsWith('{')) !== b.stdout.split('\n').find(s => s.startsWith('{'))) {
      throw new Error('Retry returned a different response')
    }
  } finally {
    first.child.stdin.destroy()
    first.child.kill()
    second?.child.kill()
  }
}

async function availabilityRaces(gate, base) {
  let fixture = base
  for (const generated of [false, true]) {
    for (const operation of ['save', 'delete', 'archive', 'restore']) {
      for (const coachFirst of [false, true]) {
        fixture += 10
        await run(['-qAt', '-c', `select run_test.availability_fixture(${fixture}, ${generated}, '${operation}')`])
        const workout = `run_test.id(${fixture + 3})`
        const program = `run_test.id(${fixture + 2})`
        const day = 'public.program_run_business_date()'
        const coachSql = {
          save: `select public.save_program_with_options(${program}, 'Changed', null, 2, '[]', '[]', ${day}, 'now', 'keep')`,
          delete: `select public.delete_program(${program})`,
          archive: `update public.workouts set archived_at = clock_timestamp() where id = ${workout}`,
          restore: `update public.workouts set archived_at = null where id = ${workout}`,
        }[operation]
        const deny = coachFirst && operation === 'save'
        const send = `select public.submit_athlete_workout_feedback(${workout}, p_completed_date => ${day})`
        const name = `${gate}-${generated ? 'generated' : 'hand'}-${operation}-${coachFirst ? 'coach' : 'athlete'}`
        const athleteActor = fixture + 1
        if (coachFirst) await race(name, coachSql, send, '', deny ? 'Workout is no longer available' : null, { secondActor: athleteActor })
        else await race(name, send, coachSql, '', null, { firstActor: athleteActor })
        await run(['-qAt', '-c', `select run_test.ok((select count(*) from public.workout_feedback where workout_id = ${workout}) = ${deny ? 0 : 1}, 'winner preserved in ${name}')`])
      }
    }
  }

  fixture += 10
  await run(['-qAt', '-c', `select run_test.availability_fixture(${fixture}, false, 'assignment')`])
  const workout = `run_test.id(${fixture + 3})`
  const athlete = `run_test.id(${fixture})`
  const assignmentAccess = `select public.program_run_feedback_allowed(${athlete}, ${workout}, public.program_run_business_date())`
  const restore = `update public.workouts set archived_at = null where id = ${workout}`
  await race(`${gate}-assignment-restore-denied-first`, assignmentAccess, restore, '\nf', null, { firstActor: fixture + 1 })
  const archive = `update public.workouts set archived_at = clock_timestamp() where id = ${workout}`
  await run(['-qAt', '-c', archive])
  await race(`${gate}-assignment-restore-first`, restore, assignmentAccess, '', null, { secondActor: fixture + 1, secondOutput: '\nt' })
  const holdLock = 'select pg_advisory_xact_lock(1944939549, 290400)'
  await race(`${gate}-writer-timeout`, holdLock, archive, '', '55P03', { holdForTimeout: true })
  await race(`${gate}-reader-timeout`, holdLock, assignmentAccess, '', '55P03', { secondActor: fixture + 1, holdForTimeout: true })
  await run(['-qAt', '-c', `update public.workout_assignments set revoked_at = clock_timestamp() where workout_id = ${workout};
    set role authenticated; select set_config('request.jwt.claim.sub',run_test.id(${fixture + 1})::text,false);
    select run_test.ok(not (${assignmentAccess}), 'restoring the workout does not restore a revoked assignment')`])

  fixture += 10
  await run(['-qAt', '-c', `select run_test.availability_fixture(${fixture}, false, 'override');
    set role authenticated; select set_config('request.jwt.claim.sub',run_test.id(${fixture + 1})::text,false);
    select public.submit_athlete_workout_feedback(run_test.id(${fixture + 3}), p_completed_date => public.program_run_business_date() - 1);
    select run_test.ok(public.program_run_feedback_allowed(run_test.id(${fixture}),run_test.id(${fixture + 3}),public.program_run_business_date()) = ${gate === 'gated'},
      'archived off-day override follows legacy entitlement until first release')`])
  fixture += 10
  await run(['-qAt', '-c', `select run_test.availability_fixture(${fixture}, false, 'offday');
    set role authenticated; select set_config('request.jwt.claim.sub',run_test.id(${fixture + 1})::text,false);
    select run_test.ok(public.program_run_feedback_allowed(run_test.id(${fixture}),run_test.id(${fixture + 3}),public.program_run_business_date()) = ${gate === 'gated'},
      'archived off-day program follows legacy entitlement until first release')`])
  const offDaySend = `set role authenticated; select set_config('request.jwt.claim.sub',run_test.id(${fixture + 1})::text,false);
    select public.submit_athlete_workout_feedback(run_test.id(${fixture + 3}), p_completed_date => public.program_run_business_date())`
  if (gate === 'gated') await run(['-qAt', '-c', offDaySend])
  else await expectFailure(['-qAt', '-c', offDaySend], 'Workout is no longer available to this athlete')
  console.log(`PASS availability races (${gate})`)
  await run(['-qAt', '-c', `select run_test.clear_availability_fixtures(${base}, ${fixture})`])
}

async function expectFailure(args, expected) {
  const session = start(args)
  session.child.stdin.end()
  const result = await session.result
  if (result.code === 0 || !result.stderr.includes(expected)) throw new Error(result.stdout + result.stderr)
}

function parentWriterDefinitions() {
  return run(['-qAt', '-c', `select jsonb_agg(replace(pg_get_functiondef(sig::regprocedure), E'\\r\\n', E'\\n') order by sig)
    from unnest(array['public.delete_program(uuid)', 'public.save_program_with_options(uuid,text,text,integer,jsonb,jsonb,date,text,text)']) sig`])
}

async function exerciseLoad() {
  await run(['-q', '-f', pathOf('supabase/tests/program_runs/load.sql')])
  await run(['-qAt', '-c', `select run_test.availability_fixture(3600, false, 'archive')`])
  const actor = id => `set statement_timeout = '20s'; set role authenticated; select set_config('request.jwt.claim.sub',run_test.id(${id})::text,false);`
  const access = `select run_test.ok(public.program_run_feedback_allowed(run_test.id(3600),run_test.id(3603),public.program_run_business_date()),'current occurrence')`
  const save = `${actor(1)} select public.save_program(run_test.id(3300),'Large roster edited',null,3,'[]','[]')`
  const first = start(['-qAt'], 'program-load-reader')
  const writer = start(['-qAt'], 'program-load-writer')
  try {
    first.child.stdin.write(`begin; ${actor(3601)} ${access};\n\\echo SHARED_HELD\n`)
    await waitFor(() => first.output().includes('SHARED_HELD'), 'first reader never took shared lock')
    await run(['-qAt', '-c', `${actor(3601)} ${access}`])
    writer.child.stdin.end(`${save};\n`)
    await waitFor(async () => (await run(['-qAt', '-c', `select exists(select 1 from pg_stat_activity
      where application_name = 'program-load-writer' and wait_event = 'advisory')`])) === 't', 'writer never waited for reader')
    // The first transaction still performs real schedule work after the
    // writer is waiting. This catches a lock upgrade or inversion.
    first.child.stdin.end(`${access};\ncommit;\n`)
    for (const session of [first, writer]) {
      const result = await session.result
      if (result.code !== 0) throw new Error(result.stderr)
    }
    await run(['-qAt', '-c', `select run_test.ok((select count(*) from chalkup_runs.days d join chalkup_runs.runs r on r.id=d.run_id
      where r.program_id=run_test.id(3300)) = 36500,'full history preserved during large resize')`])
    const started = performance.now()
    const largeResave = run(['-qAt', '-c', save.replace('Large roster edited', 'Large roster saved again')])
    const submissions = await Promise.all(Array.from({ length: 50 }, () => run(['-qAt', '-c',
      `${actor(3601)} select public.submit_athlete_workout_feedback(run_test.id(3603))`])))
    await largeResave
    if (new Set(submissions.map(result => result.split('\n').at(-1))).size !== 50) throw new Error('Concurrent sends did not create distinct receipts')
    console.log(`PASS overlapping readers, large save and 50 sends (${Math.round(performance.now() - started)} ms)`)
  } finally {
    first.child.kill()
    writer.child.kill()
  }
}

if (await run(['-qAt', '-c', "select current_database() = 'chalkup_program_runs_test' and inet_server_addr() = '127.0.0.1'::inet and to_regclass('public.athletes') is null and to_regrole('authenticated') is null"]) !== 't') {
  throw new Error('The cluster must be empty and disposable')
}
await run(['-q', '-f', '-'], await baseline())
const baselineParentWriters = availabilityUndo && await parentWriterDefinitions()
if (optionalDraftMigrations.some(file => file.endsWith('20261229030000_restrict_public_table_truncate.sql'))) {
  await run(['-q', '-f', '-'], `
    create role supabase_admin;
    revoke truncate on public.athletes from authenticated;
    grant truncate on public.athlete_day_overrides, public.messages, public.schedule_requests, public.thread_state
      to anon, authenticated;
    grant execute on function public.submit_athlete_workout_feedback(uuid,text,integer,text,integer,date) to public;
    alter default privileges for role postgres in schema public
      grant truncate, references, trigger, maintain on tables to anon, authenticated;
    alter default privileges for role supabase_admin in schema public
      grant all privileges on tables to anon, authenticated;
  `)
}
for (const file of optionalDraftMigrations) await run(['-q', '-f', file])
await run(['-q', '-f', pathOf('supabase/tests/program_runs/seed.sql')])
await run(['-q', '-f', pathOf(`supabase/migrations/${migration}`)])
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/pre_release.sql')]))
await run(['-q', '-f', pathOf('supabase/tests/program_runs/availability.sql')])
await availabilityRaces('gated', 1000)
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/contract.sql')]))
await availabilityRaces('enabled', 2000)

const commit = key => `select public.commit_program_run_choices(run_test.preview_id('${key}'))`
await race('stale', commit('winner'), commit('stale'), 'message_id', 'PT409: PROGRAM_RUN_STALE')
await race('retry', commit('retry'), commit('retry'), 'message_id', null, { sameReceipt: true })
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/verify_concurrency.sql')]))
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/choices.sql')]))
await exerciseLoad()
if (availabilityUndo) {
  await expectFailure(['-q', '-f', availabilityUndo], 'Undo later program migrations before undoing workout availability')
  await run(['-qAt', '-c', `select run_test.ok(exists(select 1 from pg_policy where polname = 'availability: current athlete feedback access'
    and pg_get_expr(polwithcheck,polrelid) like '%program_run_feedback_allowed%'), 'refused undo preserves combined feedback guard')`])
}
await run(['-q', '-f', pathOf(`supabase/rollback/${migration}`)])
console.log(await run(['-q', '-f', pathOf('supabase/tests/program_runs/verify_undo.sql')]))
await run(['-q', '-f', pathOf(`supabase/migrations/${migration}`)])
const saveSignature = 'public.save_program(uuid,text,text,integer,jsonb,jsonb)'
await run(['-qAt', '-c', `alter function ${saveSignature} set lock_timeout to '1600ms'`])
await expectFailure(['-q', '-f', pathOf(`supabase/rollback/${migration}`)], 'PROGRAM_RUN_UNDO_DRIFT')
await run(['-qAt', '-c', `alter function ${saveSignature} set lock_timeout to '1500ms'`])
await run(['-q', '-f', pathOf(`supabase/rollback/${migration}`)])
await run(['-qAt', '-c', `select run_test.ok((select count(*) from pg_namespace where nspname like 'chalkup_runs_retired_%') >= 2, 'repeated undo keeps both archives')`])
if (availabilityUndo) {
  await run(['-q', '-f', availabilityUndo])
  if (await parentWriterDefinitions() !== baselineParentWriters) throw new Error('PR57 undo did not restore the baseline writer bodies')
  await run(['-qAt', '-c', `select run_test.ok(to_regnamespace('athlete_workout_availability') is null
    and (select count(*) from public.workout_feedback where workout_id = run_test.id(21)) = 3, 'reverse-order undo retains feedback')`])
  console.log('PASS both PR57/58 undo orders')
}
if (shareUndo) {
  await run(['-q', '-f', pathOf(`supabase/migrations/${migration}`)])
  await run(['-q', '-f', shareUndo])
  await expectFailure(['-q', '-f', pathOf(`supabase/rollback/${migration}`)], 'PROGRAM_RUN_UNDO_DRIFT public.issue_scheduled_workout_share')
  await run(['-qAt', '-c', `select run_test.ok(to_regprocedure('public.issue_scheduled_workout_share(uuid,uuid,date)') is null
    and to_regnamespace('chalkup_runs') is not null, 'PR55-first refusal never recreates the removed RPC')`])
  console.log('PASS PR55-first undo fails closed')
}
