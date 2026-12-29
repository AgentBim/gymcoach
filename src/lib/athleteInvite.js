// Shared between AthleteInviteAccept and AthleteLogin: if a Supabase project
// requires email confirmation, signUp() won't return a session immediately,
// so we can't call claim_athlete_invite (which needs auth.uid()) right away.
// Stash the token and finish the claim the next time this browser actually
// logs in as that athlete.
export const PENDING_INVITE_KEY = 'chalkup_pending_invite_token'

// Called only after authentication and the coach-role check. The server RPC
// validates the invite against the authenticated account; a saved token alone
// never grants athlete access. Keep it until the linked row is visible.
export async function finishPendingAthleteInvite({ token, email, claim, findAthlete, clear }) {
  if (!token) return { athlete: null, error: null }
  const { error } = await claim(token, email)
  if (error) return { athlete: null, error }
  const result = await findAthlete()
  if (result.error || !result.data) return { athlete: null, error: result.error || null }
  clear()
  return { athlete: result.data, error: null }
}

// A link that isn't a real invite code at all (cut off, mistyped).
export const isBadInviteToken = error => error?.code === '22P02'

// What the server's answer to claim_athlete_invite means for this person.
// 'linked' covers "already linked": the server says so when this account has a
// roster row, e.g. the first claim worked but its reply was lost. Only a real
// refusal is 'rejected'; anything else (no signal, a timeout, a server fault)
// leaves the outcome 'unknown' and must not be shown as a bad invite.
export function claimOutcome(error) {
  if (!error) return 'linked'
  const message = error.message || ''
  if (/already linked to an athlete/i.test(message)) return 'linked'
  if (/registered as a coach/i.test(message)) return 'coach'
  if (/invalid or already-used/i.test(message) || isBadInviteToken(error)) return 'rejected'
  return 'unknown'
}
