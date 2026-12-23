import {
  DeleteAccountPage,
  PrivacyPolicy,
  SupportPage,
  TermsOfUse,
} from '@disposabl/kit/client/legal'
import { resolveLegalPage } from '@disposabl/kit/routes'
import { Head, usePathname } from 'one'
import { AppLogo } from '../components/AppLogo'
import { developerName, project, supportEmail } from '../lib/features'

export const hydrate = 'intent' as const

export default function LegalRoute() {
  const pathname = usePathname()
  const page = resolveLegalPage(pathname) ?? {
    id: 'privacy' as const,
    title: 'Privacy Policy',
    description: 'How data is collected, stored, used, and protected.',
  }
  const dataRequest = pathname.includes('privacy-request') || pathname.includes('data-deletion')
  const title = page.id === 'delete-account' && dataRequest ? 'Data & Account Deletion' : page.title
  const legalProps = {
    appName: project.name,
    developerName,
    supportEmail,
    logo: <AppLogo />,
  }

  return (
    <>
      <Head>
        <title>{`${title} · ${project.name}`}</title>
        <meta name="description" content={page.description} />
      </Head>
      {page.id === 'terms' ? (
        <TermsOfUse {...legalProps} />
      ) : page.id === 'delete-account' ? (
        <DeleteAccountPage {...legalProps} dataRequest={dataRequest} />
      ) : page.id === 'support' ? (
        <SupportPage {...legalProps} />
      ) : (
        <PrivacyPolicy {...legalProps} />
      )}
    </>
  )
}
