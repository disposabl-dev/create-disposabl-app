import { Head, One, Slot } from 'one'

export default function Layout() {
  return (
    <>
      <Head>
        <title>{One.AppInfo.name}</title>
        <link rel="icon" href="/app-icon.png" />
      </Head>
      <Slot />
    </>
  )
}
