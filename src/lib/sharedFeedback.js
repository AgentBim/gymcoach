// Feedback for a workout opened by share link: what the athlete has typed, and
// sending it without recording old answers against a workout the coach changed.
import { runItems, runPrescriptionSignature } from './runState'

const TIMEOUT_MS = 15000
const FEELS = ['easy', 'good', 'hard', 'veryhard']
export const NOTE_MAX = 1000
export const NO_ANSWERS = { emoji: null, rpe: null, notes: '' }
export const hasAnswers = a => !!(a.emoji || a.rpe || a.notes.trim())

/** The same comparison as a signed-in athlete's workout. A new name is not a change. */
export const sharedSignature = data => runPrescriptionSignature(runItems(data.exercises || [], data.prehab || []))

// ── What the athlete has typed: this tab only, and only for this link ──

/** Where a link's draft is kept, without storing the link itself. Null when it can't be. */
export async function draftKey(token) {
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
    return 'chalkup:share:' + [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('')
  } catch { return null }
}

/**
 * @returns { answers, signature, unconfirmed } or null
 *   signature    the version of the workout the answers were given for
 *   unconfirmed  a send whose result never came back
 */
export function readDraft(key) {
  try {
    const { answers, signature, unconfirmed } = JSON.parse(sessionStorage.getItem(key))
    return {
      answers: {
        emoji: FEELS.includes(answers.emoji) ? answers.emoji : null,
        rpe: Number.isInteger(answers.rpe) && answers.rpe >= 1 && answers.rpe <= 10 ? answers.rpe : null,
        notes: typeof answers.notes === 'string' ? answers.notes.slice(0, NOTE_MAX) : '',
      },
      signature: String(signature), unconfirmed: unconfirmed === true,
    }
  } catch { return null }
}

/** @returns whether a refresh would keep it */
export function writeDraft(key, draft) {
  if (!key) return false
  try { sessionStorage.setItem(key, JSON.stringify(draft)); return true } catch { return false }
}

export function clearDraft(key) {
  try { sessionStorage.removeItem(key) } catch { /* nothing was kept */ }
}

// ── Loading and sending ──

function withTimeout(request) {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out')), TIMEOUT_MS) })
  return Promise.race([request, late]).finally(() => clearTimeout(timer))
}

/** @returns the workout, or null when the link is expired, revoked or wrong. Throws if it couldn't be read. */
export async function loadShared(client, token) {
  const { data, error } = await withTimeout(client.rpc('get_shared_workout', { p_share_token: token }))
  if (error) throw error
  return data?.workout ? data : null
}

// submit_workout_feedback raises these without codes of their own.
const USED = /already been submitted/i
const GONE = /Assignment not found|Invalid assignment token/i
const COUNT = /Invalid completed exercise count/i
const REFUSED = /^(P0|22|23|42)/

/**
 * Sends only if the workout is still the one with `signature`.
 * onSending() runs just before the answers leave the page.
 *
 * @returns { status, data? }
 *   sent       recorded
 *   changed    not sent; data is the coach's updated workout
 *   unchecked  not sent; the workout couldn't be checked
 *   gone       not sent; the link is expired or revoked
 *   used       refused; feedback for this link already exists, from here or elsewhere
 *   refused    refused for another reason
 *   lost       no answer came back, so it may or may not have been recorded
 */
export async function sendSharedFeedback(client, { token, signature, count, answers, onSending }) {
  async function check() {
    try {
      const data = await loadShared(client, token)
      if (!data) return { status: 'gone' }
      return sharedSignature(data) === signature ? null : { status: 'changed', data }
    } catch { return { status: 'unchecked' } }
  }
  const problem = await check()
  if (problem) return problem

  onSending()
  let error
  try {
    ({ error } = await withTimeout(client.rpc('submit_workout_feedback', {
      p_share_token: token, p_emoji_rating: answers.emoji, p_rpe: answers.rpe,
      p_notes: answers.notes.trim() || null, p_exercises_completed: count,
    })))
  } catch { return { status: 'lost' } }
  if (!error) return { status: 'sent' }
  if (!REFUSED.test(error.code || '')) return { status: 'lost' }
  if (USED.test(error.message)) return { status: 'used' }
  if (GONE.test(error.message)) return { status: 'gone' }
  // The coach removed exercises after the check above.
  if (COUNT.test(error.message)) return await check() || { status: 'refused' }
  return { status: 'refused' }
}
