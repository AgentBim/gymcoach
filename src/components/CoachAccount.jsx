import { useState } from 'react'
import { useAuth } from '../hooks/useAuth'
import { useSignOut } from '../hooks/useSignOut'
import { Avatar, Button, Dialog } from './ui'

function SignOutControl({ signOut }) {
  return (
    <>
      {signOut.error && <p role="alert" style={{ fontSize: 12.5, lineHeight: 1.45, color: '#E2695A' }}>{signOut.error}</p>}
      <Button className="sign-out" onClick={signOut.run} disabled={signOut.pending} style={{ width: '100%', minHeight: 48, fontSize: 14 }}>
        {signOut.pending ? 'Signing out…' : signOut.error ? 'Try signing out again' : 'Sign out'}
      </Button>
    </>
  )
}

/** Desktop: who is signed in, and a full-width Sign out button. */
export function SidebarAccount() {
  const { coach } = useAuth()
  const signOut = useSignOut()
  const name = coach?.full_name || 'Coach'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 0 0', borderTop: '1px solid var(--br)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 12px' }}>
        <Avatar name={name} size={32} />
        <div title={name} style={{ minWidth: 0, fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div>
      </div>
      <SignOutControl signOut={signOut} />
    </div>
  )
}

/** Phones: an account button that opens the same details in a sheet. */
export function AccountButton() {
  const { user, coach } = useAuth()
  const [open, setOpen] = useState(false)
  const signOut = useSignOut()
  const name = coach?.full_name || 'Coach'
  return (
    <>
      <button type="button" className="account-button" aria-label={`Account: ${name}`} aria-haspopup="dialog" onClick={() => setOpen(true)}
        style={{ width: 44, height: 44, padding: 0, display: 'grid', placeItems: 'center', border: 'none', borderRadius: '50%', background: 'none', cursor: 'pointer', flexShrink: 0 }}>
        <Avatar name={name} size={40} />
      </button>
      {open && (
        <Dialog title="Coach account" onClose={() => setOpen(false)} busy={signOut.pending}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Avatar name={name} size={44} />
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <div style={{ fontSize: 12, color: 'var(--mu2)' }}>Signed in as</div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{name}</div>
              {user?.email && <div style={{ fontSize: 13, color: 'var(--mu2)', marginTop: 2 }}>{user.email}</div>}
            </div>
          </div>
          <SignOutControl signOut={signOut} />
        </Dialog>
      )}
    </>
  )
}
