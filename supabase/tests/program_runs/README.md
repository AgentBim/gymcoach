# Program run validation on the RTX 3070

Use the RTX 3070 and a newly initialized, throwaway PostgreSQL cluster. The runner connects as its local `postgres` role using TCP loopback and the disposable database name `chalkup_program_runs_test`. Use the cluster's local authentication configuration and a dedicated port. The runner rejects an existing application schema or Supabase roles. Initialize a new cluster for each pass so cluster-wide roles are clean. Use synthetic fixtures only.

From the repository root on that machine:

```sh
CHALKUP_3070_DISPOSABLE=yes node supabase/tests/program_runs/run.mjs 55432
```

In PowerShell set `$env:CHALKUP_3070_DISPOSABLE = 'yes'` before running the same Node command. The runner builds a synthetic baseline from the tracked fixture, selected installed-state definitions and the synthetic seed. It applies just the new migration and independent undo to that database. It uses separate `psql` connections to prove that the loser waits behind the winner, then verifies the result and message counts. Its synthetic clock replaces the statement timestamp source in the throwaway database after checking timezone behavior. The same-day and next-day undo cases cross business midnight within one UTC date. The first-enable fixture checks that an assignment without a legacy anchor keeps repeating and lets the coach act immediately.

For the combined validation, use a fresh PostgreSQL 17 cluster and extract these files from the pinned draft commits without renaming their basenames. The runner seeds the enforcing assignment index for #55 and the reviewed ACL preconditions when the canonical #56 filename is present. Run from the #58 checkout with `CHALKUP_3070_DISPOSABLE=yes`.

```sh
node supabase/tests/program_runs/run.mjs 55432 \
  /fixtures/20261229010000_attribute_shared_workout_feedback.sql \
  /fixtures/20261229020000_guard_athlete_workout_availability.sql \
  /fixtures/20261229030000_restrict_public_table_truncate.sql \
  --availability-undo=/fixtures/undo/20261229020000_guard_athlete_workout_availability.sql \
  --share-undo=/fixtures/undo/20261229010000_attribute_shared_workout_feedback.sql
```

Use actual local absolute paths. Record the draft SHAs. The runner checks refusal of #57 undo while #58 is installed, successful #58 then #57 undo, a second #58 install and undo with both archives retained, and #58 undo refusal after #55 removes the issuance RPC. Run the pinned drafts' existing bearer, archive and ACL checks with their synthetic fixture instructions during the same validation session. The combined runner ends in a deliberately drifted state after the last undo-order check. Use a separate fresh copy for the #60 client validation against the same migration order.

Once #60 is ready, run its app tests and build from the agreed combined #58/#60 checkout. Against its disposable PostgREST instance, check gate-off legacy reads, enable on the synthetic copy, then check queued current/head reads, historical labels, overrides, overflow and pagination, and the March 13 to March 18 shift with a 56-day streak. Exercise the full undo and refresh an already open tab and installed PWA. Capture any stale-contract responses before refreshing. Do not reuse the deliberately drifted runner database for this smoke test.

For both the initial gate-off state and the enabled state, the race suite exercises coach-first and athlete-first save, program deletion, archive and restore using both generated and hand-built workouts. It verifies that the waiting session is blocked on the advisory lock, checks the timeout for coach and athlete writers, and covers revoked assignment restoration and legacy off-day send compatibility. The signed-in contract checks an archived, recently replaced workout through legacy, v2 and direct feedback paths. The successful v2 fixture uses a shared exercise and a separate negative case preserves existing coach-custom exercise visibility. `choices.sql` checks exact preview text, same-program successor dates and week one, staggered release settings, stable expiry errors, coach-only batch reads and streak data across the ledger boundary.

The harness calls `tick()` directly to test logical dates, close and activation, including a second call after activation. Separately verify actual `pg_cron` delivery on the RTX cluster if that extension is available. On a fresh gated copy, configure the test timezone, install the named job and observe a `last_tick` update on two consecutive minutes with all client sessions closed. Verify the named job disappears on undo. The minute scheduler is an operational dependency for legacy field projection and recorded activation timestamps.

Expected output includes `PASS legacy edits before first release`, `PASS availability races (gated)`, `PASS program runs contract`, `PASS availability races (enabled)`, `PASS concurrent group and retry`, `PASS FrontEnd choices, scoped batch reads and date boundaries`, `PASS overlapping readers, large save and 50 sends` and `PASS independent undo`. With the undo flags it also includes `PASS both PR57/58 undo orders` and `PASS PR55-first undo fails closed`. Record load duration, lock timeouts and any rejected submissions. GitHub App checks can run unit tests and builds on the #58 branch, with database steps skipped. The Vercel preview remains disabled for the branch.
