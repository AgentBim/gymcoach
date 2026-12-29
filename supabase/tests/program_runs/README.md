# Program run validation on the RTX 3070

Use the RTX 3070 and a newly initialized, throwaway PostgreSQL cluster. The runner connects as its local `postgres` role using TCP loopback and the disposable database name `chalkup_program_runs_test`. Use the cluster's local authentication configuration and a dedicated port. The runner rejects an existing application schema or Supabase roles. Initialize a new cluster for each pass so cluster-wide roles are clean. Use synthetic fixtures only.

From the repository root on that machine:

```sh
CHALKUP_3070_DISPOSABLE=yes node supabase/tests/program_runs/run.mjs 55432
```

In PowerShell set `$env:CHALKUP_3070_DISPOSABLE = 'yes'` before running the same Node command. The runner builds a synthetic baseline from the tracked fixture, selected installed-state definitions and the synthetic seed. It applies just the new migration and independent undo to that database. It uses separate `psql` connections to prove that the loser waits behind the winner, then verifies the result and message counts. Its synthetic clock replaces the statement timestamp source in the throwaway database after checking timezone behavior. The same-day and next-day undo cases cross business midnight within one UTC date. The first-enable fixture checks that an assignment without a legacy anchor keeps repeating and lets the coach act immediately.

Repeat in a fresh cluster with the exact candidate files for #55 and #57, supplied by filename in release order after the port. Add `--availability-undo=/absolute/path/to/57-undo.sql` to exercise both undo orders. The runner first verifies that #57 undo is refused while #58 is installed and leaves the combined policy intact. It then checks successful #58 then #57 undo. Include #56 after #57 if the fixture includes the hosted table ACL and creator-role inventory from #56's validation fixture. Record the draft SHAs and keep the other drafts' existing bearer, archive and ACL checks.

For both the initial gate-off state and the enabled state, the race suite exercises coach-first and athlete-first save, program deletion, archive and restore using both generated and hand-built workouts. It verifies that the waiting session is blocked on the advisory lock, checks the timeout for coach and athlete writers, and covers revoked assignment restoration and legacy off-day send compatibility. The signed-in contract checks an archived, recently replaced workout through legacy, v2 and direct feedback paths. The successful v2 fixture uses a shared exercise and a separate negative case preserves existing coach-custom exercise visibility. `choices.sql` checks exact preview text, same-program successor dates and week one, staggered release settings, stable expiry errors, coach-only batch reads and streak data across the ledger boundary.

The harness calls `tick()` directly to test logical dates, close and activation, including a second call after activation. Separately verify actual `pg_cron` delivery on the RTX cluster if that extension is available. On a fresh gated copy, configure the test timezone, install the named job and observe a `last_tick` update on two consecutive minutes with all client sessions closed. Verify the named job disappears on undo. The minute scheduler is an operational dependency for legacy field projection and recorded activation timestamps.

Expected output includes `PASS availability races (gated)`, `PASS program runs contract`, `PASS availability races (enabled)`, `PASS concurrent group and retry`, `PASS FrontEnd choices, scoped batch reads and date boundaries` and `PASS independent undo`. With the undo flag it also includes `PASS both PR57/58 undo orders`. The branch excludes app workflow execution with `[skip ci]` because that workflow also runs databases.
