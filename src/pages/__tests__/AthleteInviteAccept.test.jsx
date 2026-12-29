// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A tiny stand-in for the server: the claim rules follow claim_athlete_invite,
// and `gate`/`fail` make a single request slow or lost.
const server = vi.hoisted(() => ({}))
vi.mock('../../lib/supabase', () => ({ supabase: {
  auth: {
    getSession: async () => ({ data: { session: server.session } }),
    onAuthStateChange: callback => { server.listener = callback; return { data: { subscription: { unsubscribe() {} } } } },
    signUp: options => server.signUp(options),
    signInWithPassword: options => server.signIn(options),
    signOut: async () => { server.login(null); return { error: null } },
  },
  from: table => server.query(() => server.profile(table)),
  rpc: (name, args) => server.query(() => server.rpc(name, args)),
} }))
vi.mock('../../lib/oauth', () => ({ signInWithGoogle: vi.fn(async () => ({ error: null })), googleErrorMessage: error => error.message }))

import { AthleteAuthProvider } from '../../hooks/useAthleteAuth'
import ProtectedAthleteRoute from '../../components/ProtectedAthleteRoute'
import AthleteInviteAccept from '../AthleteInviteAccept'
import AthleteLogin from '../AthleteLogin'
import { PENDING_INVITE_KEY } from '../../lib/athleteInvite'

const INVITE = '/athlete/invite/good-token'
const OFFLINE = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }
const refuse = message => ({ data: null, error: { code: 'P0001', message } })
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
let host, root, router, visited
const text = () => host.textContent
const button = name => [...host.querySelectorAll('button')].find(element => element.textContent === name)
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
const path = () => router.state.location.pathname

async function open(entries = ['/start', INVITE], login = <p>Login page</p>) {
  router = createMemoryRouter([
    { path: '/start', element: <p>Start</p> },
    { path: '/athlete/login', element: login },
    { path: '/athlete/invite/:token', element: <AthleteInviteAccept /> },
    { path: '/athlete', element: <ProtectedAthleteRoute><p>Athlete portal</p></ProtectedAthleteRoute> },
  ], { initialEntries: entries })
  visited = [path()]
  router.subscribe(state => visited.push(state.location.pathname))
  await act(async () => root.render(<AthleteAuthProvider><RouterProvider router={router} /></AthleteAuthProvider>))
  await settle()
}
async function submit(times = 1) {
  const [email, password] = host.querySelectorAll('input')
  await act(async () => { Simulate.change(email, { target: { value: 'sam@example.test' } }); Simulate.change(password, { target: { value: 'made-up-pass' } }) })
  await act(async () => { for (let i = 0; i < times; i++) host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  await settle()
}
const press = async name => { await act(async () => button(name).click()); await settle() }

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  const Request = globalThis.Request
  vi.stubGlobal('Request', class extends Request { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  const stored = new Map()
  vi.stubGlobal('localStorage', { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) })
  Object.assign(server, {
    session: null, listener: null, coaches: ['coach-user'],
    roster: [{ id: 'sam', full_name: 'Sam Example', invite_token: 'good-token', user_id: null }],
    claims: 0, profileReplies: [], claimReplies: [], lookupReplies: [],
    login(id) { server.session = id ? { user: { id, email: `${id}@example.test` } } : null; server.listener?.(id ? 'SIGNED_IN' : 'SIGNED_OUT', server.session) },
    signUp: vi.fn(async () => { server.login('sam-user'); return { data: { session: server.session, user: { identities: [{}] } }, error: null } }),
    signIn: vi.fn(async () => { server.login('sam-user'); return { data: { session: server.session, user: server.session.user }, error: null } }),
    query(run) {
      const result = Promise.resolve().then(run)
      const query = { select: () => query, eq: () => query, single: () => query, maybeSingle: () => query, abortSignal: () => query, then: (resolve, reject) => result.then(resolve, reject) }
      return query
    },
    // The answer is decided when the request is made, as a database would.
    async profile(table) {
      if (table === 'coaches') return { data: server.coaches.includes(server.session?.user.id) ? { id: server.session.user.id } : null, error: null }
      const row = server.roster.find(athlete => athlete.user_id && athlete.user_id === server.session?.user.id)
      const answer = { data: row ? { id: row.id, full_name: row.full_name } : null, error: null }
      const reply = server.profileReplies.shift()
      return reply ? (await reply) ?? answer : answer
    },
    async rpc(name, { p_invite_token }) {
      const user = server.session?.user.id
      const invited = server.roster.find(athlete => athlete.invite_token === p_invite_token && !athlete.user_id)
      if (name === 'get_athlete_invite') return server.lookupReplies.shift() ?? { data: invited ? [invited] : [], error: null }
      server.claims++
      // The provider has usually had its "no athlete" answer by the time a claim lands.
      await new Promise(resolve => setTimeout(resolve, 0))
      const lost = server.claimReplies.shift()
      if (lost === 'never-arrived') return OFFLINE
      if (server.coaches.includes(user)) return refuse('This account is registered as a coach and cannot accept an athlete invite')
      if (server.roster.some(athlete => athlete.user_id === user)) return refuse('This account is already linked to an athlete')
      if (!invited) return refuse('Invalid or already-used invite link')
      Object.assign(invited, { user_id: user, invite_token: null })
      return lost === 'reply-lost' ? OFFLINE : { data: invited, error: null }
    },
  })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); router?.dispose(); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('accepting an athlete invite', () => {
  it('opens the portal after creating a password, without passing the login page', async () => {
    await open(); await submit()
    expect(text()).toBe('Athlete portal')
    expect(visited).not.toContain('/athlete/login')
  })
  it('opens the portal when arriving back already signed in, as after Google or an email link', async () => {
    server.session = { user: { id: 'sam-user', email: 'sam@example.test' } }
    await open()
    expect(text()).toBe('Athlete portal')
    expect(visited).not.toContain('/athlete/login')
  })
  it('does not leave the used invite behind Back', async () => {
    await open(); await submit()
    await act(async () => router.navigate(-1)); await settle()
    expect(path()).toBe('/start')
  })
  it('ignores a "no athlete" answer from before the claim that arrives after it', async () => {
    const early = deferred()
    server.profileReplies = [early.promise]
    await open(); await submit()
    expect(text()).toBe('Athlete portal')
    await act(async () => early.resolve({ data: null, error: null })); await settle()
    expect(text()).toBe('Athlete portal')
  })
  it('creates one login and one claim for a double press', async () => {
    await open(); await submit(2)
    expect(server.signUp).toHaveBeenCalledTimes(1)
    expect(server.claims).toBe(1)
    expect(text()).toBe('Athlete portal')
  })
})

describe('a weak signal after the claim', () => {
  it('says the account is linked while the check is slow', async () => {
    const slow = deferred()
    server.profileReplies = [undefined, slow.promise]
    await open(); await submit()
    expect(text()).toContain('You’re in')
    expect(text()).toContain('Opening your training…')
    await act(async () => slow.resolve()); await settle()
    expect(text()).toBe('Athlete portal')
  })
  it('says the account is linked and offers Retry when the check fails', async () => {
    server.profileReplies = [undefined, OFFLINE]
    await open(); await submit()
    expect(text()).toContain('Your account is linked to your coach.')
    expect(host.querySelector('[role=alert]')).toBeNull()
    await press('Retry')
    expect(text()).toBe('Athlete portal')
    expect(server.claims).toBe(1)
  })
  it('stops waiting for a check that never answers', async () => {
    server.profileReplies = [undefined, new Promise(() => {})]
    await open()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const [email, password] = host.querySelectorAll('input')
    await act(async () => { Simulate.change(email, { target: { value: 'sam@example.test' } }); Simulate.change(password, { target: { value: 'made-up-pass' } }) })
    await act(async () => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await vi.advanceTimersByTimeAsync(100) })
    expect(text()).toContain('Opening your training…')
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    expect(button('Retry')).toBeTruthy()
    expect(text()).toContain('Your account is linked to your coach.')
  })
  it('opens the portal when the claim worked but its reply was lost', async () => {
    server.claimReplies = ['reply-lost']
    await open(); await submit()
    expect(text()).toBe('Athlete portal')
  })
  it('offers Retry, not a bad invite, when the claim never reached the server', async () => {
    server.claimReplies = ['never-arrived']
    await open(); await submit()
    expect(text()).toContain('Couldn’t check your invite')
    await press('Retry')
    expect(text()).toBe('Athlete portal')
    expect(server.signUp).toHaveBeenCalledTimes(1)
  })
  it('offers Retry, not a bad invite, when the invite could not be looked up', async () => {
    server.lookupReplies = [OFFLINE]
    await open()
    expect(text()).not.toContain('Invite not found')
    await press('Retry')
    expect(text()).toContain('Welcome, Sam')
  })
})

describe('invites that cannot be claimed', () => {
  const signedIn = id => { server.session = { user: { id, email: `${id}@example.test` } } }
  it('takes this person to their own portal when they already used the invite', async () => {
    Object.assign(server.roster[0], { user_id: 'sam-user', invite_token: null }); signedIn('sam-user')
    await open()
    expect(text()).toBe('Athlete portal')
  })
  it('gives no access when someone else used the invite', async () => {
    Object.assign(server.roster[0], { user_id: 'someone-else', invite_token: null }); signedIn('sam-user')
    await open()
    expect(text()).toContain('Invite not found')
    await act(async () => router.navigate('/athlete')); await settle()
    expect(text()).toBe('Login page')
  })
  it('shows an expired, invalid or cut-off invite as not found', async () => {
    await open(['/athlete/invite/old-token'])
    expect(text()).toContain('Invite not found')
    server.lookupReplies = [{ data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid' } }]
    await act(async () => router.navigate('/athlete/invite/cut-off')); await settle()
    expect(text()).toContain('Invite not found')
  })
  it('keeps a signed-in coach out of the athlete portal and the invite unused', async () => {
    signedIn('coach-user')
    await open()
    expect(text()).toContain('You’re signed in as a coach')
    expect(server.roster[0]).toMatchObject({ user_id: null, invite_token: 'good-token' })
    await press('Sign out and reopen invite')
    expect(text()).toContain('Welcome, Sam')
  })
  it('stops a coach who types their coach login into the invite form', async () => {
    server.signUp = vi.fn(async () => { server.login('coach-user'); return { data: { session: server.session, user: { identities: [{}] } }, error: null } })
    await open(); await submit()
    expect(text()).toContain('You’re signed in as a coach')
    expect(server.roster[0].user_id).toBeNull()
  })
})

describe('finishing an invite from the login page', () => {
  it('says the account is linked when only the check after the claim fails', async () => {
    localStorage.setItem(PENDING_INVITE_KEY, 'good-token')
    // The login check, the provider's own check, then the one after the claim.
    server.profileReplies = [undefined, undefined, OFFLINE]
    await open(['/athlete/login'], <AthleteLogin />); await submit()
    expect(server.roster[0].user_id).toBe('sam-user')
    expect(text()).toContain('Your account is linked to your coach')
    await submit()
    expect(text()).toBe('Athlete portal')
  })
})
