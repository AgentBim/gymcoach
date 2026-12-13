# ChalkUp maintainer handoff

ChalkUp is a React/Vite SPA backed by Supabase and deployed on Vercel. See [the app checks](../.github/workflows/app-checks.yml) for the current build and test commands.

- Coach entry: `/today`; athlete entry: `/athlete`. These are separate roles on the same authentication service.
- Use fictional accounts and a disposable database to verify authentication, notes, assignment and workout completion.
- Do not commit personal account details, service credentials, athlete information or production backups.
- Verify the exact linked Supabase project and installed versions before applying any migration. Do not replay historical migrations blindly.
- Public workout share and athlete invite links grant access only to their intended flow. Don't send real links or use them in fixtures.
- Schedule precedence: a personal date override takes priority over a program cell, then the no-program default.

Run `npm ci`, `npm test`, `npm run test:athlete-completion`, and `npm run build` before publishing.
