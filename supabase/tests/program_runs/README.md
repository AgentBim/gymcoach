# Program run validation on the RTX 3070

Use the RTX 3070 and a newly initialized, throwaway PostgreSQL cluster. The runner connects as its local `postgres` role using TCP loopback and the disposable database name `chalkup_program_runs_test`. Use the cluster's local authentication configuration and a dedicated port. The runner rejects an existing application schema or Supabase roles. Initialize a new cluster for each pass so cluster-wide roles are clean. Use synthetic fixtures only.

From the repository root on that machine:

```sh
CHALKUP_3070_DISPOSABLE=yes node supabase/tests/program_runs/run.mjs 55432
```

In PowerShell set `$env:CHALKUP_3070_DISPOSABLE = 'yes'` before running the same Node command. The runner builds a synthetic baseline from the tracked fixture, selected installed-state definitions and the synthetic seed. It applies just the new migration and independent undo to that database. It uses separate `psql` connections to prove that the loser waits behind the winner, then verifies the result and message counts. Its synthetic clock replaces the statement timestamp source in the throwaway database after checking timezone behavior. The same-day and next-day undo cases cross business midnight within one UTC date. The first-enable fixture checks that an assignment without a legacy anchor keeps repeating and lets the coach act immediately.

Repeat in a fresh cluster with the exact candidate files for #55 and #57, supplied by filename in release order after the port. Include #56 between #57 and the new migration if the cluster fixture includes the hosted table ACL and creator-role inventory from #56's own validation fixture. Record the draft SHAs and keep its existing ACL checks. The program-run contract covers the combined signed-in late submission and verifies restoration of the #57 predicate at undo. Continue to run the other drafts' bearer, archive and ACL suites separately against their fixtures.

The harness calls `tick()` directly to test logical dates, close and activation, including a second call after activation. Separately verify actual `pg_cron` delivery on the RTX cluster if that extension is available. On a fresh gated copy, configure the test timezone, install the named job and observe a `last_tick` update on two consecutive minutes with all client sessions closed. Verify the named job disappears on undo. The minute scheduler is an operational dependency for legacy field projection and recorded activation timestamps.

Expected output includes `PASS program runs contract`, `PASS concurrent group and retry`, and `PASS independent undo`. The branch excludes app workflow execution with `[skip ci]` because that workflow also runs databases.
