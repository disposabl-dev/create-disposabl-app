import { Head, Slot } from 'one'
import { appName } from '../brand'

export default function Layout() {
  return (
    <>
      <Head>
        <title>{appName}</title>
      </Head>
      <Slot />
    </>
  )
}
