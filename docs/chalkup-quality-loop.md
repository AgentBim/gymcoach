# ChalkUp: mobile quality loop

**Product test:** A coach can assign a workout, an athlete can run it between sets without hunting for the next action, and the coach can see one accurate record afterward. Premium means it feels fast, makes the next action obvious, respects interruptions, and never makes the user guess whether something saved.

## Run one slice at a time

1. **Pin the baseline.** Record the exact revision and task, start state, light/dark or display settings available, viewport and input, fixture, and what counts as success. Capture taps, unnecessary scroll, failed saves, inaccessible controls, time to usable, and screenshots where helpful. Use fictional accounts or a fixture. Do not log identifiable athlete or gym data.
2. **Pick one observed friction.** Order: data loss/privacy → blocked workflow → repeated friction → visual polish. Write a test that fails against the baseline, then fix the smallest surface that passes. Use the existing ChalkUp type, palette, and spacing. Avoid broad rebrands or rewriting the backend.
3. **Test happy path, interruption and recovery.** Include reachability at 320/390/412 CSS pixels, keyboard/focus, larger text, contrast, slow/offline states, interrupted writes, reload/resume, duplicate tap/retry, and empty states relevant to the slice. Measure from the same start state on the same environment; do not compare unlike timings. Check native safe areas and app restart on iOS/Android separately; a touch-emulated browser is not the same thing.
4. **Review like a coach and an athlete.** Compare before/after, look at the outcome rather than the implementation, and keep a fix only if it reduces friction without weakening safety, accessibility, or trust. Treat browser, packaged assets, simulator, physical phone and production as distinct evidence. Report coverage that was not possible. No production data or paid tests as a workaround.
5. **Checkpoint and queue only the next useful slice.** Record what changed, test command/result, revision, known blockers, and the next small test. Put tested code in a draft PR or an apply-ready patch, never silently merge or deploy. If a gate requires real credentials, cost, store signing, live access, or approval, park it and continue independent verification. Don't spin on unavailable devices or unchanged results. Stop once the defined v1 app bar is met, or when the remaining work genuinely needs a decision or device.

## Pass 01: gym-floor set logging

- Baseline: Today opens the first exercise with one tap. With the fictional demo expanded, the inline next-set control was not touch-reachable without scrolling at 320×568, 390×844, or 412×915.
- Candidate: the 52px bottom action remains reachable at all three sizes with zero scroll, identifies the exercise and next set, and puts “Review and finish early” in a secondary position. The existing inline set controls (including undo), rest controls, stale-workout block and finish review remain. A short repeat-tap guard on the fixed action prevents the same gesture from logging the next set.
- Verify a full synthetic run: open Today, view demo, verify touch target, mark first set, reload/reopen, resume, finish, and retry once after the response is lost. Browser fixture checks the same payload and submission key on retry; isolated PostgreSQL checks server behavior separately. Neither is a hosted coach/athlete rehearsal.
- Remaining native checks: actual safe areas and text scaling, lock/unlock, cold restart and authenticated resume with isolated data. Native tokens are still memory-only in the foundation; restore secure sign-in before putting real work on phones.

### Reproduce locally

```sh
npm ci
npm test
npm run test:athlete-completion
node scripts/media/test-test-upload-bridge.mjs
node scripts/media/test-player-policy.mjs
VITE_EXERCISE_MEDIA_ENABLED=true npm run dev -- --config scripts/floor-qa/vite.config.js --host 127.0.0.1 --port 4179 --strictPort
# In another terminal, use Python Playwright and its Chromium or set CHROMIUM:
python scripts/floor-qa/check.py --screenshots /tmp/chalkup-floor
```

The fixture uses the real Today, workout, review and media components with a fictional portfolio and intercepted backend; it is not a production route or a real account. Boot this fixture from an unchanged comparison worktree with the same helper files and pass `--baseline` to record the old inline control. The included demo asset is synthetic and only exercises media layout.

## Next slices (in order)

1. **Interruption & identity:** trace sign-in → running workout → background → cold restart → same-role restore. No real athlete data until durable native authentication and device privacy are verified.
2. **Coach-to-athlete:** generate, edit, assign and open one workout on the athlete’s phone. Trust statuses (assigned, started, submitted) and no silent loss when a workout is renamed.
3. **Coach review:** open the same result once, distinguish skipped sets from missing records, and find the next action without navigating two menus.
4. **Polish after the core loop:** contrast, typography, empty/loading/error states, media failure fallback, performance on a modest phone, and a real-device beta checklist.
