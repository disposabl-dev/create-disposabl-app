import { DeleteAccountPage, PrivacyPolicy, SupportPage, TermsOfUse } from '../legal/Legal.web'
import { resolveLegalPage } from '../../routes'
import type { DisposablFeatures } from '../../features'
import { Head, usePathname } from 'one'
import type { ReactNode } from 'react'

export function LegalRoute({ features, logo }: { features: DisposablFeatures; logo: ReactNode }) {
  const { developerName, project, supportEmail } = features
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
    logo,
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
