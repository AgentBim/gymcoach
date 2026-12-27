// Screens with unsaved edits register here, so signing out can ask first.
// Signing out removes the whole screen, which a router blocker can't stop.
const guards = new Set()

export function addSignOutGuard(ask) {
  guards.add(ask)
  return () => guards.delete(ask)
}

/** Resolves to true once every screen with unsaved edits agrees to leave. */
export async function confirmSignOut() {
  for (const ask of [...guards]) if (!(await ask())) return false
  return true
}
