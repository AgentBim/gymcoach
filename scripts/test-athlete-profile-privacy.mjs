import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const [coach, otherCoach, athleteUser, athlete, otherAthlete, invite, newAthlete] =
  Array.from({ length: 7 }, (_, i) => `72000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)
const read = name => readFile(new URL(name, import.meta.url), 'utf8')
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0]
async function role(name = 'postgres', uid = '') {
  assert.ok(['postgres', 'anon', 'authenticated'].includes(name))
  await db.exec(`reset role; set role ${name};`)
  await scalar("select set_config('request.jwt.claim.sub', $1, false)", [uid])
}
const save = (id, name, notes) => scalar('select public.save_coach_athlete_profile($1,$2,$3,$4,$5)', [id, name, 'Group A', 'Level 6', notes])
try {
  await db.exec(await read('./media/fixtures/baseline.sql'))
  await db.exec("alter table auth.users add column email text, add column raw_app_meta_data jsonb, add column raw_user_meta_data jsonb, add column email_confirmed_at timestamptz")
  for (const uid of [coach, otherCoach, athleteUser, newAthlete]) await db.query('insert into auth.users(id,email) values ($1,$2)', [uid, uid+'@example.test'])
  for (const uid of [coach, otherCoach]) await db.query("insert into public.coaches (id,full_name,email) values ($1,'Fictional coach',$2)", [uid, uid+'@example.test'])
  await db.query("insert into public.athletes (id,coach_id,user_id,full_name,notes) values ($1,$2,$3,'Fictional athlete', 'Synthetic legacy note')", [athlete, coach, athleteUser])
  await db.query("insert into public.athletes (id,coach_id,invite_token,full_name,notes) values ($1,$2,$3,'New athlete','Another synthetic note')", [otherAthlete, otherCoach, invite])
  await db.exec(await read('../supabase/migrations/20261213182500_non_destructive_google_portal_setup.sql'))
  await db.exec('begin; '+await read('../supabase/migrations/20261213214316_protect_athlete_roster_and_notes.sql')+' commit;')

  assert.equal(await scalar('select count(*) from public.athletes where notes is not null'), 0)
  assert.equal(await scalar('select count(*) from public.athlete_coach_notes'), 2)
  assert.equal(await scalar("select has_column_privilege('authenticated','public.athletes','user_id','update')"), false)
  assert.equal(await scalar("select has_column_privilege('authenticated','public.athletes','user_id','insert')"), false)
  assert.equal(await scalar("select has_column_privilege('authenticated','public.athletes','coach_id','update')"), false)
  assert.equal(await scalar("select has_table_privilege('authenticated','public.athletes','truncate')"), false)

  await role('authenticated', athleteUser)
  assert.equal(await scalar('select full_name from public.athletes where id=$1', [athlete]), 'Fictional athlete')
  assert.equal(await scalar('select notes from public.athletes where id=$1', [athlete]), null)
  assert.equal(await scalar('select count(*) from public.athlete_coach_notes'), 0)
  await assert.rejects(() => save(athlete, 'No', 'No'), /Athlete not found/)

  await role('authenticated', coach)
  assert.equal(await scalar('select notes from public.athlete_coach_notes where athlete_id=$1', [athlete]), 'Synthetic legacy note')
  assert.equal(await scalar('select count(*) from public.athlete_coach_notes where athlete_id=$1', [otherAthlete]), 0)
  await assert.rejects(() => save(otherAthlete, 'No', 'No'), /Athlete not found/)
  assert.equal(await save(athlete, 'Roster edit', 'New private note'), athlete)
  assert.equal(await scalar('select full_name from public.athletes where id=$1', [athlete]), 'Roster edit')
  assert.equal(await scalar('select notes from public.athlete_coach_notes where athlete_id=$1', [athlete]), 'New private note')
  assert.equal(await save(athlete, 'Roster edit',''), athlete)
  assert.equal(await scalar('select notes from public.athlete_coach_notes where athlete_id=$1', [athlete]), null)
  const added = await save(null, 'Coach can still add athletes', 'First note')
  assert.ok(added)
  assert.equal(await scalar('select notes from public.athlete_coach_notes where athlete_id=$1', [added]), 'First note')
  await db.query('update public.athletes set program_started_on=current_date, current_streak=3, invite_token=gen_random_uuid() where id=$1',[athlete])
  assert.equal(await scalar('select current_streak from public.athletes where id=$1', [athlete]), 3)

  await role('authenticated', newAthlete)
  assert.equal(await scalar('select (public.claim_athlete_invite($1,$2)).notes', [invite, 'ignored@example.test']), null)
  assert.equal(await scalar('select count(*) from public.athlete_coach_notes'), 0)
  await role('anon')
  await assert.rejects(() => save(null, 'No', 'No'), /permission denied/)
  await assert.rejects(() => scalar('select notes from public.athlete_coach_notes'), /permission denied/)
  console.log('PASS coach note migration, authenticated projections and grants, atomic profile save, coach/athlete/anonymous isolation, and invite profile compatibility')
} finally {
  await db.close()
}
