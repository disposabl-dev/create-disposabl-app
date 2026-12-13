import { expect, open, test } from 'one/test'
import project from '../../../disposabl.json'
import { expectFirstSelection } from './startup'

test('the starter guides work without a backend', async () => {
  const app = await open('/')
  await expect(app.getByTestId('app-name')).toHaveText(project.name)
  await expect(app.getByRole('heading', { name: 'Your app is running' })).toExist()
  await expect(app.getByRole('heading', { name: 'Open your website' })).toExist()
  for (const [name, heading] of [
    ['Native apps', 'Build for iOS, Android and macOS'],
    ['Accounts', 'Add sign-in with Convex'],
    ['API & MCP', 'Connect an AI assistant'],
    ['Web', 'Open your website'],
  ]) {
    await app.getByRole('button', { name }).tap()
    await expectFirstSelection(app, app.getByRole('heading', { name: heading }))
  }
})
