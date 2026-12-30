# Program calendar read validation

Run one combined validation on AgentBim with the final draft #60 head and #58 at `804c0112c54579fa907ed6bd6ab9936292012cf9`. Record both SHAs. The [PR #58 disposable validation guide](https://github.com/AgentBim/gymcoach/blob/804c0112c54579fa907ed6bd6ab9936292012cf9/supabase/tests/program_runs/README.md) lists the pinned prerequisite migrations and undo arguments for `node supabase/tests/program_runs/run.mjs 55432`. Use its separate fresh PostgREST copy for the app smoke test after the SQL runner finishes.

From the #60 checkout during that session, run:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run build
```

Point the built app only at the disposable PostgREST instance. Compare the legacy calendar with the RPCs absent and with the migration installed before first enable. Enable on the synthetic copy for the rest of the checks.

- Verify current and queued program names and start dates in the roster, hub and athlete week before and after coverage switches. Check historical and queued labels with ordinary workout reads hidden, and confirm the label alone supplies no workout access.
- Preview removing a personal override in a live and queued week. Check that the preview uses the underlying template cell. Verify frozen historical days keep their effective cells.
- Check adjacent 900-date athlete windows, rejection at 901 dates and roster batching within 62 dates and 5,000 rows. Verify no missing or duplicate dates.
- Use the March 12 business date with 56 logged dates through March 7. Move the initial scheduled start from March 13 to March 18 using the backend fixture. Verify the portal, hub and roster keep the streak at 56 and March 8–17 has no due days after the move. Check the first covered date, gaps between runs, optional recovery, and device dates on either side of business midnight.
- Pause choices after release and verify the calendar stays authoritative. Record any read errors or differences before refreshing.

## Full undo refresh

Stop external scheduling and apply the approved backend undo order from #58. Before refreshing, save any unsaved coach editor work through its existing save flow or record it separately. Keep each athlete tab and installed PWA open, especially when a workout draft is saved in that tab only. Leave pending workout submissions queued with their existing IDs.

In each open browser tab and installed PWA, use the console for that app context to remove only the calendar authority key, then reload the compatible app in place:

```js
sessionStorage.removeItem('chalkup:server-calendar')
location.reload()
```

The reload discards in-memory run summaries, schedule rows and streak calculations. Preserve the rest of session storage and local storage, including workout drafts and pending submission IDs. Keep the same app origin and session. Verify the roster and athlete calendar use legacy reads after reload and the unfinished workout still has its sets and original submission ID. Repeat this check with an already open tab and installed PWA. Before this targeted refresh, a stale authoritative session can report `PGRST202`.
