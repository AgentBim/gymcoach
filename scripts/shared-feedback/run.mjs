import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

if (process.argv[2] !== '--isolated-rtx3070') {
  throw new Error('Use only on the RTX 3070 in the isolated throwaway cluster described in the handoff')
}

const directory = fileURLToPath(new URL('.', import.meta.url))
const baseArgs = ['-X', '-w', '-h', '127.0.0.1', '-d', 'chalkup_share_test', '-v', 'ON_ERROR_STOP=1']

function startPsql(args, applicationName = 'chalkup-share-test') {
  const child = spawn('psql', [...baseArgs, ...args], {
    cwd: directory,
    env: { ...process.env, PGAPPNAME: applicationName, PGCONNECT_TIMEOUT: '5' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const run = { child, stdout: '', stderr: '', closed: false }
  child.stdout.setEncoding('utf8').on('data', chunk => { run.stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { run.stderr += chunk })
  child.stdin.on('error', () => { /* a failing psql is reported by its exit result */ })
  run.done = new Promise(resolve => {
    child.on('error', error => { run.stderr += error.message })
    child.on('close', code => {
      run.closed = true
      resolve(code)
    })
  })
  return run
}

async function runPsql(args) {
  const run = startPsql(args)
  run.child.stdin.end()
  assert.equal(await run.done, 0, run.stderr || run.stdout)
  return run.stdout
}

async function until(check, run, message) {
  const deadline = Date.now() + 15000
  while (!run.closed && Date.now() < deadline) {
    if (await check()) return
    await delay(100)
  }
  const stderr = run.stderr.trim()
  assert.fail(stderr ? `${message}\n${stderr}` : message)
}

await runPsql(['-f', 'setup.sql'])

const migration = '../../supabase/migrations/20261229010000_attribute_shared_workout_feedback.sql'
const dropIndex = 'drop index public.workout_feedback_assignment_once_key;'
const malformedIndexes = [
  ['missing index', dropIndex],
  ['wrong key', `${dropIndex} create unique index workout_feedback_assignment_once_key
    on public.workout_feedback (workout_id) where assignment_id is not null;`],
  ['wrong predicate', `${dropIndex} create unique index workout_feedback_assignment_once_key
    on public.workout_feedback (assignment_id) where athlete_id is not null;`],
  ['nonunique index', `${dropIndex} create index workout_feedback_assignment_once_key
    on public.workout_feedback (assignment_id) where assignment_id is not null;`],
]
// Simulate intermediate catalog states in the isolated fixture only. Each
// failed psql migration exits with its transaction still aborted and rolls back.
for (const flag of ['indisvalid', 'indisready', 'indislive', 'indimmediate']) {
  malformedIndexes.push([flag, `update pg_catalog.pg_index set ${flag} = false
    where indexrelid = 'public.workout_feedback_assignment_once_key'::regclass;`])
}
for (const [label, change] of malformedIndexes) {
  const run = startPsql(['-f', '-'], 'chalkup-share-index-rejection')
  run.child.stdin.end(`begin;\n${change}\n\\i ${migration}\n`)
  assert.equal(await run.done, 3, `${label}: expected psql script failure\n${run.stderr}`)
  assert.match(run.stderr, /Expected an enforcing public\.workout_feedback_assignment_once_key index/, label)
}

await runPsql(['-f', 'check.sql'])

const first = startPsql(['-qAt'], 'chalkup-share-first')
let second
try {
  first.child.stdin.write(String.raw`
    begin;
    set local statement_timeout = '30s';
    set local idle_in_transaction_session_timeout = '30s';
    set local role anon;
    select public.submit_workout_feedback(lpad('27', 64, '0'), p_notes => 'winner');
    \echo first-holds-lock
  `)
  await until(() => first.stdout.includes('first-holds-lock'), first, 'First send failed to hold the lock')

  second = startPsql(['-qAt', '-c', `
    set statement_timeout = '30s';
    set role anon;
    select public.submit_workout_feedback(lpad('27', 64, '0'), p_notes => 'loser');
  `], 'chalkup-share-second')
  second.child.stdin.end()
  await until(async () => (await runPsql(['-qAt', '-c', "set statement_timeout = '5s'", '-c', `
    select exists (
      select 1 from pg_stat_activity waiting, pg_stat_activity blocking
      where waiting.application_name = 'chalkup-share-second'
        and blocking.application_name = 'chalkup-share-first'
        and blocking.pid = any(pg_blocking_pids(waiting.pid))
    );
  `])).trim() === 't', second, 'Expected the second send to block behind the first transaction')

  first.child.stdin.end('commit;\n')
  assert.equal(await first.done, 0, first.stderr)
  assert.notEqual(await second.done, 0, 'The second send unexpectedly succeeded')
  assert.match(second.stderr, /Feedback has already been submitted for this assignment/)
} finally {
  if (!first.closed) first.child.kill()
  if (second && !second.closed) second.child.kill()
  await Promise.all([first.done, second?.done])
}

await runPsql(['-f', 'undo-check.sql'])
console.log('Shared feedback SQL, parallel send and undo checks passed.')
