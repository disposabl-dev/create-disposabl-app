import './Legal.web.css'
import type { ReactNode } from 'react'
import { developerName, project, supportEmail } from '../../features'
import { AppLogo } from '../AppLogo'

const privacy = '/legal/privacy'
const terms = '/legal/terms-of-use'
const deleteAccount = '/legal/delete-account'
const support = '/legal/support'

export function LegalAgreement() {
  return (
    <p className="auth-agreement">
      By continuing, you agree to our
      <br />
      <a href={privacy} target="_blank" rel="noreferrer">
        Privacy Policy
      </a>
      {' and '}
      <a href={terms} target="_blank" rel="noreferrer">
        Terms of Use
      </a>
    </p>
  )
}

function LegalPage({
  title,
  embedded = false,
  children,
}: {
  title: string
  embedded?: boolean
  children: ReactNode
}) {
  if (embedded) {
    return (
      <div className="legal-page is-embedded">
        <article>
          <h1>{title}</h1>
          {children}
          <nav aria-label="Legal and support">
            <a href={privacy}>Privacy Policy</a>
            <a href={terms}>Terms of Use</a>
            <a href={deleteAccount}>Delete Account</a>
            <a href={support}>Support</a>
          </nav>
        </article>
      </div>
    )
  }
  return (
    <main className="legal-page">
      <article>
        <a href="/" className="legal-home">
          <AppLogo />
          {project.name}
        </a>
        <h1>{title}</h1>
        {children}
        <nav aria-label="Legal and support">
          <a href={privacy}>Privacy Policy</a>
          <a href={terms}>Terms of Use</a>
          <a href={deleteAccount}>Delete Account</a>
          <a href={support}>Support</a>
        </nav>
      </article>
    </main>
  )
}

export function PrivacyPolicy({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Privacy Policy" embedded={embedded}>
      <p>
        This page explains how {project.name} (operated by {developerName}) handles information when
        you use an account, upload files, or connect another app.
      </p>
      <h2>Your account</h2>
      <p>
        When you create an account with a password, we store your username and a password hash. If
        you use Google or Apple, the provider handles your sign-in and may share a verified email
        address with us.
      </p>
      <h2>Sessions and devices</h2>
      <p>
        We use session tokens to keep you signed in. When you approve a desktop sign-in, the browser
        sends an encrypted session to the requesting computer. The approval request expires after
        five minutes.
      </p>
      <h2>Files and connected apps</h2>
      <p>
        Files you upload are associated with your account. We use Convex to run the service and may
        use a separate storage provider for files. A connected app can access information through
        the permissions you approve. Review the app’s own privacy policy before granting access.
      </p>
      <h2>Account deletion and your choices</h2>
      <p>
        You can sign out on a shared device, change a password, deny a connection request, or
        permanently delete your account from Settings. See our{' '}
        <a href={deleteAccount}>Delete Account &amp; Data</a> page for full details or visit{' '}
        <a href={support}>Support</a> for help.
      </p>
    </LegalPage>
  )
}

export function TermsOfUse({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Terms of Use" embedded={embedded}>
      <p>
        These terms apply when you use {project.name}, provided by {developerName}. If you disagree
        with them, please do not use the service.
      </p>
      <h2>Account access</h2>
      <p>
        Keep your password, session links and API keys private. Approve a sign-in only if you
        requested it and recognize the device. Tell the operator of {project.name} if you believe
        someone else has accessed your account.
      </p>
      <h2>Using the service</h2>
      <p>
        Use the service lawfully. Do not interfere with its operation, bypass access restrictions,
        or access another person’s account or files without permission.
      </p>
      <h2>Your content</h2>
      <p>
        Only upload content you have permission to use. You retain your rights to that content and
        allow us to store, process and deliver it to provide the service.
      </p>
      <h2>Connected apps</h2>
      <p>
        Review each permission request before allowing access. Actions performed with your API key
        or an approved connection can affect your account and data. Only share access with apps you
        trust.
      </p>
    </LegalPage>
  )
}

export function DeleteAccountPage({
  embedded = false,
  dataRequest = false,
}: {
  embedded?: boolean
  dataRequest?: boolean
} = {}) {
  return (
    <LegalPage
      title={dataRequest ? 'Data & Account Deletion' : 'Delete Account & Data'}
      embedded={embedded}
    >
      <p>
        You can permanently delete your {project.name} account (published by {developerName}) or
        request deletion of specific data at any time.
      </p>
      <h2>Delete directly in the app or on the web</h2>
      <ol>
        <li>Open {project.name} and sign in.</li>
        <li>Go to Settings.</li>
        <li>Select Delete account and confirm permanent deletion.</li>
      </ol>
      <h2>Delete specific data without deleting your account</h2>
      <p>
        You can delete individual content, chats, and uploaded files directly inside{' '}
        {project.name} while keeping your account active. To request deletion of some or all
        associated data <strong>without</strong> deleting your account,{' '}
        {supportEmail ? (
          <>
            email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
          </>
        ) : (
          <>contact the operator of {project.name}</>
        )}{' '}
        from your registered email address (or include your username) with the subject &ldquo;Data
        deletion request — {project.name}&rdquo; and list the data you want removed. Verified
        requests are processed within 30 days.
      </p>
      <h2>Request deletion without signing in</h2>
      <p>
        If you have already uninstalled the app or cannot sign in,{' '}
        {supportEmail ? (
          <>
            email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
          </>
        ) : (
          <>contact the operator of {project.name}</>
        )}{' '}
        from your registered email address (or include your username) with the subject &ldquo;Delete
        my {project.name} account&rdquo;. Verified requests are processed within 30 days.
      </p>
      <h2>What gets deleted</h2>
      <ul>
        <li>Your account profile, username, email address, and sign-in credentials.</li>
        <li>Active device sessions and approval links.</li>
        <li>Content, uploaded files, and saved preferences associated with your account.</li>
      </ul>
      <h2>What may be retained</h2>
      <ul>
        <li>
          Completed payment receipts and tax records may be retained strictly as required by law.
        </li>
        <li>
          Security and abuse-prevention logs (without account profile details) may be retained for
          up to 30 days.
        </li>
      </ul>
      <h2>Active subscriptions</h2>
      <p>
        Deleting your account does not automatically cancel recurring App Store or Google Play
        subscriptions. Cancel active subscriptions in your Apple Account or Google Play settings to
        prevent future renewal charges.
      </p>
    </LegalPage>
  )
}

export function SupportPage({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Support" embedded={embedded}>
      <p>
        Need help with {project.name} by {developerName}? Here is how to get support with your
        account, subscriptions, and privacy requests.
      </p>
      <h2>Contact support</h2>
      <p>
        {supportEmail ? (
          <>
            Email us anytime at <a href={`mailto:${supportEmail}`}>{supportEmail}</a> with your
            account username and device type.
          </>
        ) : (
          <>Contact the operator of {project.name} with your account username and device type.</>
        )}
      </p>
      <h2>Common help topics</h2>
      <ul>
        <li>
          <strong>Manage subscriptions:</strong> Manage App Store or Google Play subscriptions in
          your device’s store account settings.
        </li>
        <li>
          <strong>Delete your account &amp; data:</strong> Review steps on our{' '}
          <a href={deleteAccount}>Delete Account &amp; Data</a> page.
        </li>
        <li>
          <strong>Policies:</strong> Read our <a href={privacy}>Privacy Policy</a> and{' '}
          <a href={terms}>Terms of Use</a>.
        </li>
      </ul>
    </LegalPage>
  )
}
