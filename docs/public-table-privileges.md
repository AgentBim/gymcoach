# Public table privileges

Migration `20261229030000` revokes only `TRUNCATE` from the reviewed client table ACLs and their public-schema table defaults. RLS does not apply to `TRUNCATE`. The migration also removes the legacy athlete feedback RPC's `PUBLIC` execution grant and verifies that `anon` no longer inherits it. The reviewed catalog has no separate direct `anon` grant to restore. See the [PostgreSQL TRUNCATE reference](https://www.postgresql.org/docs/17/sql-truncate.html) and [default privilege reference](https://www.postgresql.org/docs/17/sql-alterdefaultprivileges.html).

## Compatibility

- `src/pages/athlete/AthleteFinish.jsx` calls `submit_athlete_workout_feedback_v2` as the signed-in athlete. Older signed-in clients can still call `submit_athlete_workout_feedback`.
- `src/lib/sharedFeedback.js` reads links through `get_shared_workout` and sends through `submit_workout_feedback`. Both endpoints continue to serve anonymous and signed-in link visitors. Screens, payloads, responses and error messages stay the same.
- Existing row privileges and policies continue to govern reads, inserts, updates and deletes. The migration changes no function bodies, application data, service-role grants or legacy feedback semantics.
- The feedback-attribution and removed-workout repairs can be reviewed or deployed independently. This migration changes neither attribution nor link/workout lifecycle behavior. Validate the unchanged ACL contract on the sibling integration baseline too. If a sibling changes an RPC owner or its grants, or changes an existing `TRUNCATE` grant in this scope, reconcile the preconditions and undo before approving the combined release.

## Isolated validation on the RTX 3070

Provision a throwaway PostgreSQL 17 instance on the RTX 3070 with a database named `chalkup_privileges_test`. Use synthetic data only. The harness needs `psql`, Node.js, a loopback-only listener, and existing test credentials for `postgres`. Set `PGPORT` to the isolated instance and supply its password via an untracked password file if needed.

The pre-migration schema needs the reviewed public relations and ACLs, auth roles and an `auth.uid()` implementation that reads `request.jwt.claim.sub`. The older `scripts/media/fixtures/baseline.sql` can seed the original table shapes. A baseline that uses it also needs an overlay for the reviewed later tables, ACLs, policies and functions. Use the supplied catalog definitions for the two signed-in feedback RPCs and the token RPC, the current `get_shared_workout` signature and semantics, and the reviewed feedback and assignment constraints, particularly the two partial unique indexes on feedback. Stub auth only. The test needs working row policies and real feedback writes. Its seed script generates the test identities, assignments, workouts and existing feedback row.

Set up the default ACLs from the reviewed catalog for public-schema tables as each creator role. For both client roles, `postgres` starts with `TRUNCATE, REFERENCES, TRIGGER, MAINTAIN` and `supabase_admin` starts with all eight table privileges. The migration removes only `TRUNCATE`. Validate both role configurations using separate throwaway instances or fresh baselines:

1. A managed-like instance bootstrapped by a different test administrator, with `postgres` unable to change `supabase_admin` defaults. Pass `expect_managed_revoke=false` and expect the migration warning.
2. An instance where the test `postgres` already has authority over both sets of defaults. Pass `expect_managed_revoke=true` and expect both revokes. This exercises the branch and its undo without any permission change in the migration.

From the repo root on the RTX 3070:

```sh
psql -X -w -h 127.0.0.1 -U postgres -d chalkup_privileges_test -v expect_managed_revoke=false -f supabase/tests/public_table_privileges/checks.sql
node supabase/tests/public_table_privileges/concurrent.mjs
```

The sequential suite rolls back its fixtures at the end. It compares the ACLs before and after apply and undo, probes the defaults on a new `postgres` table, checks existing feedback rows, tests rightful and foreign athletes, owning and foreign coaches, anonymous RPC access, valid/expired/revoked/removed assignment links, and duplicate sends. The parallel suite uses two real transactions and an observer to prove that the second send blocks before the first commits. It checks that each pair stores one row, that the signed-in retry returns the original ID, and that the shared retry returns the existing duplicate error. The parallel suite commits synthetic fixtures and executes the ACL undo. Discard its database afterward. Neither suite belongs in CI.

## Release and rollback

1. After isolated validation and separate owner approval, reconcile the target ledger and grants against the reviewed pre-migration state. The supplied PostgreSQL 17.6 ledger has 68 entries, includes the PR 41 changes, and differs from the repository's older migration versions. Apply only the reviewed new migration using the approved targeted release process. Keep other privilege changes out of the release window. An ACL precondition failure rolls back this migration and calls for catalog reconciliation.
2. Record whether the managed-owner default revocation succeeded. If it was denied, the warning identifies the remaining default for objects created by `supabase_admin`. Use `postgres` for app-owned public tables and review the ACLs on any new managed-owned public table. Resolve the managed defaults separately through the existing authorized provider/owner process. Do not modify role memberships, assume the managed role or transfer ownership to make the migration pass.
3. Verify effective `TRUNCATE` for both app roles against current public tables, the legacy signed-in execute grant, the v2 and token RPC grants, and both creator defaults. The approved test and release procedures can verify normal coach, signed-in athlete and anonymous share flows.
4. For rollback, run [the scoped undo](../supabase/rollback/20261229030000_restrict_public_table_truncate.sql) as `postgres` after confirming that nobody has edited the target grants since apply. The undo restores the direct table grants recorded in the reviewed catalog, the legacy `PUBLIC` execute grant and the prior creator defaults. It leaves a still-present managed grant pair alone. If the provider changed those defaults separately, reconcile against the recorded release outcome before running undo. Keep the migration history intact and record the rollback through the approved release process.
