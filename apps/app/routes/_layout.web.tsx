import { Head, Slot } from 'one'
import project from '../../../disposabl.json'

export default function Layout() {
  return (
    <>
      <Head>
        <title>{project.name}</title>
      </Head>
      <Slot />
    </>
  )
}
