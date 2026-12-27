import { expect, it } from 'vitest'
import { assignmentIsActive } from '../workoutAssignmentStatus'

it('treats an assignment as active strictly before expiration and until revocation', () => {
  const now = Date.parse('2026-12-13T18:00:00Z')
  const expires = { expires_at: '2026-12-13T18:00:01Z', revoked_at: null }
  expect(assignmentIsActive(expires, now)).toBe(true)
  expect(assignmentIsActive(expires, now + 1000)).toBe(false)
  expect(assignmentIsActive({ ...expires, revoked_at: '2026-12-13T17:59:59Z' }, now)).toBe(false)
  expect(assignmentIsActive(undefined, now)).toBe(false)
})
