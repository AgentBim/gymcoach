import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const id = n => `63000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [coach, athlete, coach2, athlete2, record, invite, emailCoach, contact] = Array.from({ length: 8 }, (_, i) => id(i + 1))
const read = path => readFile(new URL(path, import.meta.url), 'utf8')
async function scalar(sql,args=[]) { return Object.values((await db.query(sql,args)).rows[0])[0] }
async function auth(uid) {
  await db.exec('reset role; set role authenticated')
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid])
}
try {
  await db.exec(await read('./media/fixtures/baseline.sql'))
  await db.exec("alter table auth.users add column email text, add column raw_app_meta_data jsonb, add column raw_user_meta_data jsonb, add column email_confirmed_at timestamptz")
  await db.exec(await read('../supabase/migrations/20261213182500_non_destructive_google_portal_setup.sql'))
  await db.exec('create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user()')
  for (const uid of [coach, athlete, coach2, athlete2]) await db.query("insert into auth.users values ($1,$2,'{\"provider\":\"google\"}',null,now())",[uid,uid+'@invalid.test'])
  await db.query("insert into auth.users values ($1,'coach@email.invalid','{\"provider\":\"email\"}',null,now()), ($2,'athlete@email.invalid','{\"provider\":\"email\"}','{\"role\":\"athlete\"}',now())",[emailCoach,contact])
  assert.equal(await scalar('select count(*) from public.coaches'), 1)
  await auth(coach)
  assert.equal(await scalar('select public.activate_google_coach()'), coach)
  assert.equal(await scalar('select public.activate_google_coach()'), coach)
  assert.equal(await scalar('select count(*) from public.coaches'), 1)
  await db.exec('reset role')
  await db.query("insert into public.athletes (id,coach_id,full_name,invite_token) values ($1,$2,'Fictional Athlete',$3)",[record,coach,invite])
  await auth(athlete)
  const taken = await scalar('select (public.claim_athlete_invite($1,$2)).id',[invite,'ignored-legacy@invalid.test'])
  assert.equal(taken,record)
  assert.equal(await scalar('select email from public.athletes where id=$1',[record]),athlete+'@invalid.test')
  await assert.rejects(() => scalar('select public.activate_google_coach()'), /already linked/)
  await db.exec('reset role')
  assert.equal(await scalar('select count(*) from public.coaches where id=$1',[athlete]),0)
  assert.equal(await scalar('select count(*) from public.coaches where id=$1',[coach]),1)
  assert.equal(await scalar("select has_function_privilege('anon','public.activate_google_coach()','execute')"),false)
  assert.equal(await scalar("select has_function_privilege('anon','public.claim_athlete_invite(uuid,text)','execute')"),false)
  console.log('Google portal: intentional and idempotent coach activation, athlete invite and email ownership, no dual role, and anonymous execution denied')
} finally {
  await db.close()
}
