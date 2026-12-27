import { Fragment, type ReactNode } from "react";
import { LegalLinks } from "../ui/_shared";

const ROUTES = [
  ["/legal/privacy", "Privacy Policy"],
  ["/legal/terms-of-use", "Terms of Use"],
  ["/legal/delete-account", "Delete Account"],
  ["/legal/support", "Support"],
] as const;
const [privacy, terms, deleteAccount, support] = ROUTES.map(([href]) => href);

export type LegalPageConfig = {
  appName: string;
  developerName?: string;
  supportEmail?: string;
  logo?: ReactNode;
  embedded?: boolean;
};
export const LegalAgreement = () => (
  <LegalLinks
    prefix={
      <>
        By continuing, you agree to our
        <br />
      </>
    }
    className="leading-4 [&_a]:text-inherit"
  />
);

const LEGAL_PAGE =
  "min-h-dvh bg-background font-sans text-base leading-[1.65] text-foreground wrap-anywhere";
const LEGAL_ARTICLE =
  "mx-auto max-w-[40rem] pt-[calc(32px+env(safe-area-inset-top))] pr-[calc(24px+env(safe-area-inset-right))] pb-[calc(48px+env(safe-area-inset-bottom))] pl-[calc(24px+env(safe-area-inset-left))] [&_a]:text-inherit [&_a]:underline [&_a]:underline-offset-2 [&_h1]:mt-10 [&_h1]:mb-3 [&_h1]:text-[clamp(2rem,6vw,2.75rem)] [&_h1]:font-bold [&_h1]:leading-[1.1] [&_h1]:tracking-[-0.04em] [&_h2]:mt-7 [&_h2]:mb-1.5 [&_h2]:text-[1.2rem] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_p]:m-0 [&_p]:text-muted-foreground [&_ul]:mt-2.5 [&_ul]:mb-0 [&_ul]:list-disc [&_ul]:pl-[1.35rem] [&_ul]:text-muted-foreground [&_ol]:mt-2.5 [&_ol]:mb-0 [&_ol]:list-decimal [&_ol]:pl-[1.35rem] [&_ol]:text-muted-foreground [&_li+li]:mt-1.5";

function LegalPage({
  title,
  appName,
  logo,
  embedded = false,
  intro,
  sections,
}: {
  title: string;
  appName: string;
  logo?: ReactNode;
  embedded?: boolean;
  intro: ReactNode;
  sections: ReadonlyArray<readonly [string, ReactNode]>;
}) {
  const article = (
    <article className={LEGAL_ARTICLE}>
      {!embedded && (
        <a href="/" className="inline-flex items-center gap-2.5 font-semibold !no-underline">
          {logo}
          {appName}
        </a>
      )}
      <h1>{title}</h1>
      <p>{intro}</p>
      {sections.map(([heading, body]) => (
        <Fragment key={heading}>
          <h2>{heading}</h2>
          {body}
        </Fragment>
      ))}
      <nav
        className="mt-9 flex flex-wrap gap-5 border-t border-border pt-5"
        aria-label="Legal and support"
      >
        {ROUTES.map(([href, label]) => (
          <a key={href} href={href}>
            {label}
          </a>
        ))}
      </nav>
    </article>
  );
  return embedded ? article : <main className={LEGAL_PAGE}>{article}</main>;
}

const Contact = ({ appName, supportEmail }: { appName: string; supportEmail?: string }) =>
  supportEmail ? (
    <>
      email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
    </>
  ) : (
    <>contact the operator of {appName}</>
  );

export const PrivacyPolicy = ({
  appName,
  developerName = appName,
  logo,
  embedded,
}: LegalPageConfig) => (
  <LegalPage
    title="Privacy Policy"
    appName={appName}
    logo={logo}
    embedded={embedded}
    intro={
      <>
        This page explains how {appName} (operated by {developerName}) handles information when you
        use an account, upload files, or connect another app.
      </>
    }
    sections={[
      [
        "Your account",
        <p>
          When you create an account with a password, we store your username and a password hash. If
          you use Google or Apple, the provider handles your sign-in and may share a verified email
          address with us.
        </p>,
      ],
      [
        "Sessions and devices",
        <p>
          We use session tokens to keep you signed in. When you approve a desktop sign-in, the
          browser sends an encrypted session to the requesting computer. The approval request
          expires after five minutes.
        </p>,
      ],
      [
        "Files and connected apps",
        <p>
          Files you upload are associated with your account. We use Convex to run the service and
          may use a separate storage provider for files. A connected app can access information
          through the permissions you approve. Review the app’s own privacy policy before granting
          access.
        </p>,
      ],
      [
        "Account deletion and your choices",
        <p>
          You can sign out on a shared device, change a password, deny a connection request, or
          permanently delete your account from Settings. See our{" "}
          <a href={deleteAccount}>Delete Account &amp; Data</a> page for full details or visit{" "}
          <a href={support}>Support</a> for help.
        </p>,
      ],
    ]}
  />
);

export const TermsOfUse = ({
  appName,
  developerName = appName,
  logo,
  embedded,
}: LegalPageConfig) => (
  <LegalPage
    title="Terms of Use"
    appName={appName}
    logo={logo}
    embedded={embedded}
    intro={
      <>
        These terms apply when you use {appName}, provided by {developerName}. If you disagree with
        them, please do not use the service.
      </>
    }
    sections={[
      [
        "Account access",
        <p>
          Keep your password, session links and API keys private. Approve a sign-in only if you
          requested it and recognize the device. Tell the operator of {appName} if you believe
          someone else has accessed your account.
        </p>,
      ],
      [
        "Using the service",
        <p>
          Use the service lawfully. Do not interfere with its operation, bypass access restrictions,
          or access another person’s account or files without permission.
        </p>,
      ],
      [
        "Your content",
        <p>
          Only upload content you have permission to use. You retain your rights to that content and
          allow us to store, process and deliver it to provide the service.
        </p>,
      ],
      [
        "Connected apps",
        <p>
          Review each permission request before allowing access. Actions performed with your API key
          or an approved connection can affect your account and data. Only share access with apps
          you trust.
        </p>,
      ],
    ]}
  />
);

export const DeleteAccountPage = ({
  appName,
  developerName = appName,
  supportEmail,
  logo,
  embedded,
  dataRequest = false,
}: LegalPageConfig & { dataRequest?: boolean }) => (
  <LegalPage
    title={dataRequest ? "Data & Account Deletion" : "Delete Account & Data"}
    appName={appName}
    logo={logo}
    embedded={embedded}
    intro={
      <>
        You can permanently delete your {appName} account (published by {developerName}) or request
        deletion of specific data at any time.
      </>
    }
    sections={[
      [
        "Delete directly in the app or on the web",
        <ol>
          <li>Open {appName} and sign in.</li>
          <li>Open Account, or go to Settings on your phone.</li>
          <li>Select Delete account and confirm permanent deletion.</li>
        </ol>,
      ],
      [
        "Delete specific data without deleting your account",
        <p>
          To request deletion of specific data <strong>without</strong> deleting your account,{" "}
          <Contact appName={appName} supportEmail={supportEmail} /> from your registered email
          address (or include your username) with the subject &ldquo;Data deletion request —{" "}
          {appName}&rdquo; and list the data you want removed. Verified requests are processed
          within 30 days.
        </p>,
      ],
      [
        "Request deletion without signing in",
        <p>
          If you have already uninstalled the app or cannot sign in,{" "}
          <Contact appName={appName} supportEmail={supportEmail} /> from your registered email
          address (or include your username) with the subject &ldquo;Delete my {appName}{" "}
          account&rdquo;. Verified requests are processed within 30 days.
        </p>,
      ],
      [
        "What gets deleted",
        <ul>
          <li>Your account profile, username, and linked sign-in identities.</li>
          <li>Active device sessions and approval links.</li>
          <li>Uploaded files and API access grants associated with your account.</li>
        </ul>,
      ],
      [
        "What may be retained",
        <ul>
          <li>
            Completed payment receipts and tax records may be retained strictly as required by law.
          </li>
          <li>
            Security and abuse-prevention logs (without account profile details) may be retained for
            up to 30 days.
          </li>
        </ul>,
      ],
      [
        "Active subscriptions",
        <p>
          Deleting your account does not cancel subscriptions. Before deleting it, open Account and
          choose Manage subscription, or cancel through the store where you subscribed.
        </p>,
      ],
    ]}
  />
);

export const SupportPage = ({
  appName,
  developerName = appName,
  supportEmail,
  logo,
  embedded,
}: LegalPageConfig) => (
  <LegalPage
    title="Support"
    appName={appName}
    logo={logo}
    embedded={embedded}
    intro={
      <>
        Need help with {appName} by {developerName}? Here is how to get support with your account,
        subscriptions, and privacy requests.
      </>
    }
    sections={[
      [
        "Contact support",
        <p>
          {supportEmail ? (
            <>
              Email us anytime at <a href={`mailto:${supportEmail}`}>{supportEmail}</a> with your
              account username and device type.
            </>
          ) : (
            <>Contact the operator of {appName} with your account username and device type.</>
          )}
        </p>,
      ],
      [
        "Common help topics",
        <ul>
          <li>
            <strong>Manage subscriptions:</strong> Manage App Store or Google Play subscriptions in
            your device’s store account settings.
          </li>
          <li>
            <strong>Delete your account &amp; data:</strong> Review steps on our{" "}
            <a href={deleteAccount}>Delete Account &amp; Data</a> page.
          </li>
          <li>
            <strong>Policies:</strong> Read our <a href={privacy}>Privacy Policy</a> and{" "}
            <a href={terms}>Terms of Use</a>.
          </li>
        </ul>,
      ],
    ]}
  />
);
