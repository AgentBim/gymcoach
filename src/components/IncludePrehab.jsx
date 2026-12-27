export default function IncludePrehab({ checked, onChange, children }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 44, padding: '8px 12px', border: `1px solid ${checked ? 'var(--ac)' : 'var(--br2)'}`, borderRadius: 8, cursor: 'pointer' }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} style={{ width: 20, height: 20, accentColor: 'var(--ac)', flexShrink: 0 }} />
      <span style={{ minWidth: 0, fontSize: 14, lineHeight: 1.4 }}>
        <strong style={{ display: 'block' }}>Include prehab</strong>
        <span style={{ display: 'block', fontSize: 13, color: 'var(--mu2)' }}>{children}</span>
      </span>
    </label>
  )
}
