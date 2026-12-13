import { expect, test } from 'vitest'
import { assignmentIsActive } from './workoutAssignmentStatus'

test('coach assignment status matches the athlete portal at the expiry boundary', () => {
  const now = Date.parse('2026-12-13T18:00:00Z')
  expect(assignmentIsActive({ expires_at: '2026-12-13T18:00:01Z' }, now)).toBe(true)
  expect(assignmentIsActive({ expires_at: '2026-12-13T18:00:00Z' }, now)).toBe(false)
  expect(assignmentIsActive({ expires_at: '2026-12-13T17:59:59Z' }, now)).toBe(false)
  expect(assignmentIsActive({ expires_at: '2026-12-13T18:00:01Z', revoked_at: '2026-12-12T10:00:00Z' }, now)).toBe(false)
  expect(assignmentIsActive(undefined, now)).toBe(false)
})
