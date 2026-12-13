import { useSignInWithUsernamePassword } from '@convex-dev/auth/methods/username-password/react'
import { useConvexAuth } from 'convex/react'
import { useLoader, useSearchParams } from 'one'
import { useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AuthPage, Redirect, Session } from '../components/AuthPage.web'
import { afterLogin } from '../components/loginRedirect'

export function loader() {
  return { convexUrl: process.env.VITE_CONVEX_URL || process.env.CONVEX_URL || null }
}

function SignIn() {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const redirectTo = afterLogin(useSearchParams().get('redirectTo'))
  const { signIn, pending } = useSignInWithUsernamePassword(api.auth)
  const [failed, setFailed] = useState(false)

  if (isLoading) return <p role="status">Checking session…</p>
  if (isAuthenticated) return <Redirect to={redirectTo} />
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const result = await signIn({
          username: String(data.get('username')),
          password: String(data.get('password')),
        })
        setFailed(result.status !== 'complete')
      }}
    >
      <h1>Sign in</h1>
      {redirectTo !== '/' && <p>Sign in to review the connection request.</p>}
      <label>
        Username
        <input name="username" autoComplete="username" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {failed && <p role="alert">Sign-in failed. Check your details and try again.</p>}
      <button className="primary" type="submit" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
}

export default function Login() {
  const { convexUrl } = useLoader(loader)
  return (
    <AuthPage title="Sign in">
      <Session convexUrl={convexUrl}>
        <SignIn />
      </Session>
    </AuthPage>
  )
}
