// Match the athlete portal's strict expiry boundary. Invalid/missing dates are not active.
export function assignmentIsActive(assignment, now = Date.now()) {
  return !!assignment && !assignment.revoked_at && Date.parse(assignment.expires_at) > now
}
