// Today's live database, which has no program-run functions. Wraps a test's
// Supabase double so those two reads get the reply PostgREST gives, without
// the test's own rpc double seeing them.
const READS = new Set(['get_athlete_program_runs', 'get_roster_program_runs'])
export const asked = []

export function withoutRuns(api) {
  return new Proxy(api, { get: (target, key) => key !== 'rpc' ? target[key] : (name, args) => {
    if (!READS.has(name)) return target.rpc(name, args)
    asked.push(name)
    const reply = Promise.resolve({ data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name} in the schema cache` } })
    return Object.assign(reply, { abortSignal: () => reply })
  } })
}
