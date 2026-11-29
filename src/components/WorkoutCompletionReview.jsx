import { completionSummary } from '../lib/workoutCompletion'

/** Historical snapshots remain accurate when a coach later edits a workout. */
export default function WorkoutCompletionReview({ snapshot }) {
  const summary = completionSummary(snapshot)
  if (!summary) return null
  return <div style={{ marginTop: 10, fontSize: 13.5, lineHeight: 1.5 }}>
    <div style={{ fontWeight: 700 }}>{summary.completed}/{summary.total} sets completed{summary.remaining > 0 ? ' · Finished early' : ''}</div>
    {summary.prehabTotal > 0 && <div style={{ color: 'var(--mu2)' }}>Prehab: {summary.prehabCompleted}/{summary.prehabTotal} sets</div>}
    <details style={{ marginTop: 4 }}>
      <summary style={{ cursor: 'pointer', minHeight: 44, paddingTop: 12, paddingBottom: 12, color: 'var(--ac)', fontWeight: 600 }}>View exercise completion</summary>
      <ul style={{ paddingLeft: 18, margin: '0 0 6px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {summary.items.map(item => <li key={`${item.group}:${item.row_id}`}>
          <span style={{ fontWeight: 600 }}>{item.name || 'Exercise'}</span>{item.group === 'prehab' ? ' · Prehab' : ''}
          <span style={{ display: 'block', color: 'var(--mu2)' }}>{item.reps ? `${item.prescribed_sets} × ${item.reps} reps` : item.duration_seconds ? `${item.prescribed_sets} × ${item.duration_seconds}s` : `${item.prescribed_sets} sets`}</span>
          <span style={{ display: 'block', color: 'var(--mu2)' }}>{item.completed_sets}/{item.prescribed_sets} sets{item.completed_sets === 0 ? ' · Skipped' : item.completed_sets < item.prescribed_sets ? ' · Partially completed' : ' · Complete'}</span>
        </li>)}
      </ul>
    </details>
  </div>
}
