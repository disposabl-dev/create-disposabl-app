import { expect, open, test } from 'one/test'

test(
  'consent needs a connection request',
  async () => {
    const app = await open('/connect')
    await expect(app.getByText('No connection request')).toExist()
    await expect(app.getByRole('button', { name: 'Allow access' })).toHaveCount(0)
  },
  { targets: ['web'] },
)
