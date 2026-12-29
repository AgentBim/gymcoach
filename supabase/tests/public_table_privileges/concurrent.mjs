import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const dir = fileURLToPath(new URL('.', import.meta.url))
const args = [
  '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
  '-h', '127.0.0.1', '-U', 'postgres', '-d', 'chalkup_privileges_test',
]
const exec = promisify(execFile)
const psql = (...options) => exec('psql', [...args, ...options], { timeout: 20_000 })
const query = sql => psql('-c', sql)
const migration = resolve(dir, '../../migrations/20261229030000_restrict_public_table_truncate.sql')
const undo = resolve(dir, '../../rollback/20261229030000_restrict_public_table_truncate.sql')
const athlete = '30000000-0000-4000-8000-000000000003'
const submission = '30000000-0000-4000-8000-000000000024'
const completion = JSON.stringify({
  version: 1,
  items: [{
    group: 'main',
    row_id: '30000000-0000-4000-8000-000000000021',
    exercise_id: '30000000-0000-4000-8000-000000000020',
    prescribed_sets: 3,
    completed_sets: 3,
    reps: 10,
    duration_seconds: null,
    rest_seconds: 30,
  }],
})
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

async function race(role, uid, call) {
  const session = label => [
    `set application_name = '${label}';`,
    'begin;',
    "set local statement_timeout = '15s';",
    `set local role ${role};`,
    `set local request.jwt.claim.sub = '${uid}';`,
    `select ${call};`,
  ].join('\n')
  const first = spawn('psql', args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(first, 'close')
  const output = createInterface({ input: first.stdout })

  try {
    first.stdin.write(`${session('chalkup_acl_first')}\n`)
    const { value: firstId } = await output[Symbol.asyncIterator]().next()
    assert.match(firstId, uuid)

    const second = query(`${session('chalkup_acl_second')} commit;`)
      .then(result => ({ id: result.stdout.trim() }), error => ({ error }))
    let blocked = false
    for (let attempt = 0; attempt < 40 && !blocked; attempt++) {
      const result = await query(`
        select exists (
          select 1 from pg_stat_activity waiting cross join pg_stat_activity holding
          where waiting.application_name = 'chalkup_acl_second'
            and holding.application_name = 'chalkup_acl_first'
            and holding.pid = any(pg_blocking_pids(waiting.pid))
        );`)
      blocked = result.stdout.trim() === 't'
      if (!blocked) await delay(100)
    }
    assert.ok(blocked, 'The second send must wait on the first transaction')

    first.stdin.end('commit;\n')
    const [code] = await closed
    assert.equal(code, 0)
    return { firstId, ...await second }
  } finally {
    output.close()
    if (first.exitCode === null) {
      first.kill()
      await closed
    }
  }
}

const applied = await psql('-1', '-f', resolve(dir, 'seed.sql'), '-f', migration)
if (applied.stderr) process.stderr.write(applied.stderr)

try {
  const share = await race('anon', '', "public.submit_workout_feedback(repeat('e', 64))")
  assert.match(share.error?.stderr ?? '', /P0001: Feedback has already been submitted for this assignment/)
  const shareRows = await query(`
    select f.id from public.workout_feedback f
    join public.workout_assignments a on a.id = f.assignment_id
    where a.assignment_token = repeat('e', 64);`)
  assert.equal(shareRows.stdout.trim(), share.firstId)

  const signed = await race('authenticated', athlete, `public.submit_athlete_workout_feedback_v2(
    '30000000-0000-4000-8000-000000000010', '${submission}', '${completion}'::jsonb)`)
  if (signed.error) throw signed.error
  assert.equal(signed.id, signed.firstId)
  const signedRows = await query(`select id from public.workout_feedback where submission_id = '${submission}';`)
  assert.equal(signedRows.stdout.trim(), signed.firstId)
  console.log('PASS overlapping share and signed-in sends each stored one feedback row')
} finally {
  await psql('-f', undo)
}
