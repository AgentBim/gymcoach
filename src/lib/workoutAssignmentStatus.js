export function assignmentIsActive(assignment, now = Date.now()) {
  return !!assignment && assignment.revoked_at == null && Date.parse(assignment.expires_at) > now
}
