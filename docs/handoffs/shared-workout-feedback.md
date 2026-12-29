# Shared workout feedback attribution

## Backend contract

The existing `/share/<token>` URL, `get_shared_workout` read RPC, and `submit_workout_feedback` signature, defaults, UUID result and existing execute grants are compatible. A valid share token is a bearer credential. A signed-in viewer has the same ability to submit as an anonymous viewer with that token. The assignment determines the athlete regardless of the viewer's login. Existing RLS determines who can read the saved row. The submit RPC verifies that the athlete and workout belong to the assignment's coach and rejects missing, revoked, expired and archived assignments or workouts. An expired or removed link uses the existing unavailable error.

- Generic and previously issued links record `athlete_id` from the assignment and explicitly write a NULL `completed_date`. An adjacent calendar entry, the assignment and submission timestamps, and the coach's or athlete's local day are insufficient evidence of the intended occurrence.
- The coach-only `issue_scheduled_workout_share(p_athlete_id, p_workout_id, p_occurrence_date)` accepts the selected calendar date and returns a token for the existing URL. The server verifies ownership and resolves the effective training or recovery workout at issuance in one schedule snapshot. Overrides take precedence, including rest days. The program cycles from the Monday of the start week. The private record binds the token, assignment, athlete, workout, coach and date. A schedule move or edit after issuance does not retarget that token. If the occurrence should no longer accept feedback, the coach can revoke the link.
- The current unique assignment per workout and athlete still applies. Issuance can create a fresh assignment, or return the same active scheduled token on retry. It refuses a pair with an existing generic, revoked, expired or differently dated assignment. A generic renewal that rotates the token has NULL occurrence attribution. Repeated scheduled shares for the same workout and athlete alongside existing assignments require a separate assignment lifecycle design. Deleting a prior assignment just to issue another link can detach historical feedback and should be avoided.
- The assignment row lock and existing partial unique index keep one share submission per assignment, including simultaneous sends and a retry following a lost success response. The retry returns the existing “already been submitted” error consumed by `src/lib/sharedFeedback.js`. The portal's v2 submission ID and set snapshot flow are independent. Cross-channel deduplication for a share and a portal log on the same date is outside this migration.

## Archived links and token rotation

The existing `get_shared_workout` checks the assignment token, revocation and expiry. Its workout join has no archive predicate, so a pre-existing archived workout with an active assignment can still open via its URL. Migration 20261229010000 denies submit for that same link. The normal `archive_workouts` RPC sets the archive flag and revokes assignments, so those links stop opening through the existing revocation check.

Roster renewal rejects an archived workout. For an eligible workout, renewal of a revoked or expired assignment replaces the token on the same assignment row. The old URL loses both read and submit access, the new URL opens the same workout as a generic assignment, and any prior feedback still occupies the same assignment's one submission slot. Athlete Hub's Undo restores revocation on the same token when it has not rotated. That restores the original date binding if the workout is eligible and the link has not expired.

The removed-workout follow-up should make `get_shared_workout` reject archived workouts even if the assignment remains active. Preserve the read RPC signature, grants and payload, including exercise media. Check synthetic archived workouts with both active and revoked assignments, rotation on an eligible workout, and ordinary active URLs in the combined release before approval.

## Screen behavior and follow-up

| Screen | Current behavior after migration |
| --- | --- |
| Coach Today | `useRoster.js` loads feedback for roster athlete IDs. `Today.jsx` shows **Completed today** for `completed_date === todayLocal()`. Trained counts and week dots come from dated feedback and roster schedule status. A scheduled share for today can appear and count when due. A generic share is absent from Completed today and schedule metrics. |
| Coach Inbox | `useInbox.js` and `inbox.js` use a 21-day `submitted_at` window and group feedback by roster `athlete_id`. Both newly attributed generic and scheduled shares can appear under the athlete, subject to RLS. It marks unread by comparing submission time to the thread's coach read marker. |
| Coach athlete hub | `AthleteHub.jsx` queries by `athlete_id` and orders history by `submitted_at`. A generic share can appear in history with a blank day label. Calendar completion and trends depend on `completed_date`. |
| Athlete portal | `athleteDataLoad.js` loads RLS-visible feedback by the athlete ID. `useAthletePortal.jsx` indexes non-NULL `completed_date` values by day. Today and Week use those date keys for logged states, and Progress uses them for the calendar, streak and stats. An unscheduled share is present in the fetched rows but does not appear as a logged calendar day. |

The calendar share action must call the issuance RPC with the date the coach selected. Existing `AssignModal` and `AthleteHub` copy actions remain generic. A Today or athlete history view that should show unscheduled shares needs a submitted-time activity list labeled as unscheduled, with calendar completion and streaks still using verified dates. Current calendar summaries can treat any feedback on a date as the day's log, including if the schedule was changed after issuance or if a portal completion was also submitted. A calendar follow-up should use workout and occurrence identity where the view must distinguish these cases. Keep the read and submit payloads that the current shared page already uses.

## Release and undo

Apply only `supabase/migrations/20261229010000_attribute_shared_workout_feedback.sql` after approval and RTX validation. The supplied baseline is PostgreSQL 17.6 with 68 ledger entries, including PR #41 and differing earlier versions. Verify the target ledger entry is absent, the existing submit RPC matches the supplied definition and ACL, the new object names are unused, and the assignment-token uniqueness, feedback partial unique index, archive column and effective schedule relations match the expected shape. Apply the single migration transaction and record its version through the approved release mechanism. Keep old migration files out of the apply operation.

The migration checks the named `public.workout_feedback_assignment_once_key` before creating objects or replacing the writer. It requires the expected unique btree on `assignment_id` with the `assignment_id IS NOT NULL` predicate, and requires PostgreSQL to report the index as live, valid, ready and immediately enforcing uniqueness. The transaction locks the feedback table against concurrent index DDL while allowing ordinary reads and writes. If the check fails, stop and diagnose the schema drift separately.

Compare the pending attribution, removed-workout and least-privilege siblings against the exact release base again before approval. If an attribution change also replaces the submit RPC, reconcile its body and undo together. The removed-workout work owns read-side visibility and workout deletion or archive behavior. This migration enforces the existing archive flag on submit and uses current assignment foreign-key actions. Coordinate if those lifecycle rules or lock order change. The least-privilege work owns grants and policies on existing tables and RPCs. The new issuance grant is limited to authenticated callers and the RPC checks ownership. Check both orders in the isolated model if the sibling changes schema defaults, role inheritance, or how the definer resolves assignment or schedule rows. Keep the legacy bearer RPC available to `anon` and verify rightful-athlete and coach SELECT access after composition. PR #48's prescription recheck and error handling remain compatible. The test fixture models the supplied subset, so compare the exact sibling diffs once available.

Undo is `supabase/rollback/20261229010000_attribute_shared_workout_feedback.sql`, outside the migration scan. Confirm the current RPC is the version being undone and downstream migrations have no dependency on the new objects. If scheduled issuance has been activated, pause it before undo and explicitly approve retiring the date bindings. Export the binding records through an approved restricted channel first if exact dates must be recoverable on a later release. Undo restores the supplied RPC body and preserves the existing function identity and grants. Assignment URLs and feedback rows survive. An unsubmitted scheduled link returns to legacy behavior, with NULL athlete and date on submit until attribution is redeployed. A fresh apply restores attribution but cannot recover the dropped date bindings. Follow the approved ledger reconciliation procedure for this one version.

## One historical row for separate approval

The migration performs no historical correction. After an owner identifies the exact feedback UUID and confirms the assignment, workout, coach, athlete and submission timestamp against historical evidence, an authorized operator can preview and propose this athlete-only correction in a controlled session. Require the saved share token to match the assignment token and the submission to be within the recorded assignment window. Skip the row if the assignment is gone, was renewed with a different token, the evidence disagrees, or the update would affect anything other than one row. Preserve the NULL date unless there is separately documented evidence of the exact historical occurrence and separate approval for a dated correction.

```sql
begin;

with candidate as (
  select f.id, wa.athlete_id
  from public.workout_feedback f
  join public.workout_assignments wa on wa.id = f.assignment_id
  join public.athletes a on a.id = wa.athlete_id and a.coach_id = wa.coach_id
  join public.workouts w on w.id = wa.workout_id and w.coach_id = wa.coach_id
  where f.id = :'feedback_id'::uuid
    and f.assignment_id = :'expected_assignment_id'::uuid
    and f.workout_id = :'expected_workout_id'::uuid
    and wa.workout_id = f.workout_id
    and wa.coach_id = :'expected_coach_id'::uuid
    and wa.athlete_id = :'expected_athlete_id'::uuid
    and f.submitted_at = :'expected_submitted_at'::timestamptz
    and f.submitted_at >= wa.assigned_at and f.submitted_at < wa.expires_at
    and (wa.revoked_at is null or f.submitted_at < wa.revoked_at)
    and f.share_token = wa.assignment_token
    and f.athlete_id is null and f.completed_date is null
  for update of f
  for share of wa, a, w
)
update public.workout_feedback f
set athlete_id = candidate.athlete_id
from candidate
where f.id = candidate.id and f.athlete_id is null and f.completed_date is null
returning f.id, f.assignment_id, f.workout_id, f.athlete_id, f.completed_date, f.submitted_at;

rollback;
```

For an approved correction, re-run the guarded transaction, verify the single returned row and save the before and after identifiers and changed field in the approved audit channel before committing. Keep the correction outside the migration ledger.

## RTX 3070 validation

Run only on the RTX 3070 with a fresh, throwaway PostgreSQL 17.6 cluster and synthetic data. Use a dedicated loopback port and an empty database named `chalkup_share_test`. The runner needs Node.js, PostgreSQL `psql` on PATH, and a cluster superuser for fixture setup, role simulation and lock inspection. Set `PGPORT` and `PGUSER` for that cluster and configure local authentication so `psql -w` succeeds without interactive login. The fixture creates cluster-global `anon`, `authenticated` and `service_role` roles, which must be absent. No Supabase project, production dump, network endpoint or migration-history replay is needed.

```text
node scripts/shared-feedback/run.mjs --isolated-rtx3070
```

`setup.sql` layers synthetic rows and the relevant 17.6 catalog differences over the checked-in baseline fixture. The runner first exercises the forward migration with missing, wrongly defined, nonunique, invalid, unready, non-live and non-immediate indexes in separate aborted transactions. Flag changes use synthetic system catalog updates confined to those transactions. `check.sql` verifies that the rejected attempts left the original writer and no new objects, then applies the migration on the valid baseline. It checks original rows and grants, rightful and foreign athlete reads, foreign coach reads and issuance, anonymous uses and denied direct access, verified program and override dates, edits after issuance, expiration, revocation, archive, removal, ownership mismatch, legacy dates, token rotation and duplicate retries. The runner uses separate `psql` sessions and verifies a genuine lock wait before releasing the winning submission. `undo-check.sql` checks the restored function definition and ACL, all existing rows and assignment URLs, continued duplicate protection, and legacy writes after undo. The cluster can be discarded after collecting the result. PostgREST behavior, the browser and full sibling composition are outside this focused harness.

Run the complete harness on the RTX 3070 against the commit under review. The separately authorized GitHub App checks exercise the repository's standard synthetic migration replay.
