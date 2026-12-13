import { expect, open, test } from 'one/test'
import { authenticationEnabled } from '@disposabl/kit/features'

for (const path of [
  '/sign-up',
  '/sign-in',
  '/signup',
  '/signin',
  '/login',
  '/get-started',
] as const) {
  test(
    path + ' uses the homepage and the authentication setting',
    async () => {
      const app = await open(path)
      const account = app.getByRole('heading', { name: 'Create your account' })
      if (!authenticationEnabled) {
        await expect(account).toHaveCount(0)
        await expect(app.getByRole('button', { name: 'Count 0' })).toExist()
        return
      }
      await expect(account).toExist()
      await app.getByRole('button', { name: 'Sign in' }).tap()
      await expect(app.getByRole('button', { name: 'Sign up' })).toExist()
      await app.getByRole('button', { name: 'Close' }).tap()
      await expect(app.getByRole('button', { name: 'Count 0' })).toExist()
    },
    { targets: ['web'] },
  )
}

test(
  'mobile opens username sign-in by default',
  async () => {
    const app = await open('/')
    const signIn = app.getByRole('button', { name: 'Sign in' })
    if (!authenticationEnabled) {
      await expect(signIn).toHaveCount(0)
      return
    }
    if (await signIn.count()) await signIn.tap()
    else {
      await expect(app.getByRole('link', { name: 'Sign in' })).toExist()
      return
    }
    await expect(app.getByText('Username')).toExist()
    await expect(app.getByText('Password')).toExist()
    await app.getByRole('button', { name: 'Sign up' }).tap()
    await expect(app.getByText('Create your account')).toExist()
  },
  { targets: ['headless', 'ios'] },
)
