# Signed-in workout availability

Migration `20261229020000` applies these rules to athlete access:

| Change | Behavior after commit |
| --- | --- |
| Archive workout | Direct assignments stop granting access. A workout still referenced in the athlete's active program or personal override stays readable and sendable, including its exercise and prehab prescription. |
| Revoke or expire assignment | That assignment stops granting access. A separate active program or override can still grant access, including after archive. |
| Unassign program, remove a program day, or remove an override | The removed path stops granting access. A remaining program or override still qualifies. For an unarchived workout, a valid assignment also qualifies. |
| Hard delete | The workout is unavailable. Existing delete-with-history protection and explicit cascade behavior continue to apply. |

Existing feedback rows and their SELECT policies stay intact for the athlete and
the owning coach. The coach can still read the archived workout. Athlete history
can still use the stored v2 snapshot. An embedded `workouts(name)` can become
null for older rows without a snapshot. Show a fallback label for those rows
and keep the date, stats, and notes visible.

Both signed-in submission RPCs write as the caller. The restrictive feedback
policy checks the exact athlete on the row, locks the active program before
its workouts, and locks one qualifying path. Both coach save entry points
and program deletion acquire the program row ahead of child edits. Continuing
sends read the replacement schedule after the save commits. A change to the
prescription itself can still require review of a v2 draft. Removing the
last path first rejects a new write.
If the feedback write obtains the access locks first, removal waits and the
committed completion remains history. The clock is checked after acquiring an
assignment lock. A matching v2 retry for a committed submission ID still
returns the existing row ID after access is gone. Legacy submissions carry no
idempotency key and retain their existing retry behavior.

### Mid-workout and offline

The server cannot withdraw workout details or checked sets already on a device.
Keep the athlete's local draft and refresh access on reconnect or before a
new send. After a definite unavailable response, mark the draft unsent, offer
a return to the updated plan, and stop automatic retry of that unavailable
draft. A transport timeout is ambiguous. Retry the original v2 submission ID
and payload to resolve whether the server accepted it before removal. A race
can surface as a row-level security error (`42501`) at the write boundary.
An individual lock wait in the insert guard is limited to 1.5 seconds.
Treat lock timeouts (`55P03`) and concurrent plan reassignment (`40001`)
as retryable with the original submission ID and payload.
Recheck availability before labeling a generic rejection as removed. An active
program or override may still permit the workout after assignment removal.
Schedule entries with hidden workout details should show an unavailable state.

### Compatibility and release

- The new policies intersect with current permissive policies and retain
  existing signatures, owners, grants, rows and snapshot validation. The
  delete and options-save RPCs gain an owned program row lock at entry.
  The new private schema is for policy execution and needs no PostgREST exposure.
- Share reads and submissions still use their bearer token contract. The
  normal archive RPC revokes assignments and hard delete removes them. A
  previously inconsistent archived row with an active bearer token, or a token
  reactivated by an existing privileged path after archive, still follows the
  share RPC's own authorization. This migration targets signed-in athlete RLS.
- Share feedback attribution and the legacy anonymous EXECUTE revoke can apply
  independently. The share RPC's definer insert bypasses these athlete
  policies regardless of attribution. Direct insert attribution remains a
  separate contract. Keep the signed-in feedback RPCs as
  invokers with a working insert policy path. If least privilege removes their
  underlying permissions or changes them to definers, that sibling must carry
  equivalent locking authorization and rerun the matrix. A restrictive policy
  alone cannot authorize an insert.
- Compare the target catalog to the preconditions below and confirm migration
  ID `20261229020000` is free. The supplied PostgreSQL 17.6 catalog has 68 ledger
  entries, including PR 41, with earlier versions differing from this checkout.
  Apply only this migration through the approved release path. Replaying the
  directory would assume a different baseline.
- Undo with `supabase/rollback/20261229020000_guard_athlete_workout_availability.sql`.
  Run as the DDL owner. It drops the named policies and private helpers and
  removes the two inserted locks. Undo #58 first if installed.
  Archive/revocation state and feedback committed while the guard was active
  persist. Use the approved ledger procedure for rollout/rollback bookkeeping.

### Program runs integration (draft #58)

The reviewed #58 integration keeps the policy name used here and replaces its
predicate when installed after #57. Its current feedback and recent-workout
helpers both filter out archived workouts before checking dated schedule and
late-completion paths. That blocks legitimate archived scheduled or late
sends even while its feature gate is off. Before a combined release, #58
needs to apply the archive restriction to the direct-assignment fallback,
retain dated schedule and late reads/sends, and acquire its schedule advisory
lock before the workout row with a bounded wait. Retest gate off and on,
including the late day, a foreign athlete, expired assignments, idempotent
retry, concurrent template changes and undo. Review #58's resulting lock order
with the existing schedule-move and roster RPCs before enabling endings.

### RTX 3070 validation only

Use an isolated, disposable PostgreSQL 17.6 instance or database, provisioned
with synthetic rows only. Supply a reviewed, schema-only prechange baseline
that matches the supplied catalog. The harness assumes:

- `anon`, `authenticated`, and `service_role` exist. The test connection is a
  local schema owner with `BYPASSRLS` and the ability to set client roles.
- `auth.users(id, email)` accepts synthetic users and `auth.uid()` reads
  `request.jwt.claim.sub`. Use an isolated Auth stub or a compatible local
  Supabase auth schema. User creation must permit the fixture to insert its own
  coach and athlete rows.
- The public tables, constraints, RLS policies and grants match the supplied
  baseline, including `archived_at`, the exercise and prehab SELECT policies,
  the snapshot columns/validator and the partial feedback uniqueness indexes.
  Provide the signed-in and share RPCs, archive, delete and roster RPCs, and
  their dependencies. The old media fixture by itself predates these objects.
- Use `psql` and Python 3.11 or later with `psycopg` 3. Run the concurrency
  harness with `-P` so the script directory stays off the import path and
  `concurrent.py` cannot shadow Python's standard-library `concurrent` package. Set
  `WORKOUT_AVAILABILITY_TEST_DSN` to the isolated database connection using
  local environment configuration and keep credentials out of shell history
  and artifacts.

From the repo root on the RTX 3070, with the baseline loaded:

```sh
psql "$WORKOUT_AVAILABILITY_TEST_DSN" -X -v ON_ERROR_STOP=1 -f supabase/tests/workout_availability/fixture.sql
psql "$WORKOUT_AVAILABILITY_TEST_DSN" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261229020000_guard_athlete_workout_availability.sql
psql "$WORKOUT_AVAILABILITY_TEST_DSN" -X -v ON_ERROR_STOP=1 -f supabase/tests/workout_availability/contract.sql
psql "$WORKOUT_AVAILABILITY_TEST_DSN" -X -v ON_ERROR_STOP=1 -f supabase/rollback/20261229020000_guard_athlete_workout_availability.sql
psql "$WORKOUT_AVAILABILITY_TEST_DSN" -X -v ON_ERROR_STOP=1 -f supabase/tests/workout_availability/verify_undo.sql
psql "$WORKOUT_AVAILABILITY_TEST_DSN" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261229020000_guard_athlete_workout_availability.sql
python -P supabase/tests/workout_availability/concurrent.py
```

The SQL checks rightful/foreign athletes, owning/foreign coaches, anonymous
reads and sends, active/expired/revoked/removed link behavior, independent
access paths, direct RLS, legacy and v2 sends, duplicate IDs, preserved history,
original API ACLs, and undo. The race tests use separate committed connections
and `pg_blocking_pids` to confirm real overlap. They cover schedule save and
delete in both orders for hand-built and generated workouts, with foreign
athlete denials in each case, plus archive, revocation, expiry during the wait,
override removal and duplicate v2 sends under the default PostgREST isolation
level. Discard the
database after the race tests. Repeat on a fresh isolated copy for any combined
sibling release, checking that the intended share ACLs and attribution still
hold.

GitHub App checks are separately authorized and run their built-in database
coverage. The focused contract and concurrency harness run only on the RTX 3070.
