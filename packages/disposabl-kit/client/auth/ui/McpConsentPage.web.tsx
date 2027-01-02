import { useQuery } from "convex/react";
import { useRouter } from "one";
import { useEffect, useState, type ReactNode } from "react";
import { useMcpConsent, type McpConsentApi } from "../../mcp-consent";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Separator,
  Spinner,
} from "../../ui";
import { UserBadge } from "../../ui/_shared";
import type { AccountApi } from "../client";
import { usePageParams, useWebAuth } from "../web";
import { AuthAlert } from "./AccountActions";
import { AuthShell } from "./AuthPage.web";

function SignedInBadge({ api }: { api: Pick<AccountApi, "account"> }) {
  const account = useQuery(api.account);
  return account ? <UserBadge inline label={account.label} subtitle="Signed in as" /> : null;
}

function RedirectToLogin({ requestId }: { requestId: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(
      `/login?redirectTo=${encodeURIComponent(`/connect?request=${encodeURIComponent(requestId)}`)}`,
    );
  }, [router, requestId]);
  return (
    <div className="flex justify-center py-6" role="status" aria-busy="true">
      <Spinner aria-label="Redirecting to sign in" />
    </div>
  );
}

function ConsentCardBody({
  api,
  authApi,
  appName,
  requestId,
}: {
  api: McpConsentApi;
  authApi: Pick<AccountApi, "account">;
  appName: string;
  requestId: string;
}) {
  const consent = useMcpConsent({ api, requestId }),
    [scopesOpen, setScopesOpen] = useState(false);
  if (consent.status === "loading" || consent.status === "submitting")
    return (
      <div className="flex justify-center py-8" role="status" aria-busy="true">
        <Spinner aria-label="Loading connection request" />
      </div>
    );
  if (consent.status === "complete")
    return (
      <p role="status" className="m-0 text-center text-sm text-muted-foreground">
        Return to your agent to continue.
      </p>
    );
  if (consent.status === "expired") {
    return (
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
          Link expired
        </h1>
        <p className="m-0 text-sm text-muted-foreground">
          Start a new connection from your client and try again.
        </p>
      </div>
    );
  }
  if (consent.status === "signed-out") return <RedirectToLogin requestId={requestId} />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
          Connect to {appName}
        </h1>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Allow{" "}
          <strong className="font-semibold text-foreground">
            <bdi>{consent.clientName}</bdi>
          </strong>{" "}
          (unverified client) to access your account.
        </p>
      </div>
      <SignedInBadge api={authApi} />
      {consent.userCode && (
        <div
          data-ph-block=""
          data-ph-mask=""
          className="rounded-xl bg-muted/60 px-4 py-3 text-center"
        >
          <p className="m-0 mb-1 text-xs text-muted-foreground">
            Only approve if your agent shows this code.
          </p>
          <strong
            data-ph-block=""
            data-ph-mask=""
            className="block font-mono text-xl font-semibold tracking-[0.18em] text-foreground tabular-nums"
          >
            {consent.userCode}
          </strong>
        </div>
      )}
      {consent.scopes.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5">
          <Collapsible open={scopesOpen} onOpenChange={setScopesOpen}>
            <CollapsibleTrigger className="flex w-full items-center justify-between border-0 bg-transparent p-0 text-xs font-medium text-foreground">
              <span>Permissions ({consent.scopes.length})</span>
              <span className="text-muted-foreground">{scopesOpen ? "Hide" : "Show"}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="pt-2.5">
                <Separator className="mb-2.5" />
                <ul className="m-0 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                  {consent.scopes.map((scope, index) => (
                    <li key={index}>{scope}</li>
                  ))}
                </ul>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      )}
      {consent.error && <AuthAlert>{consent.error}</AuthAlert>}
      <div className="flex gap-2.5 pt-1">
        <Button variant="outline" size="lg" className="flex-1" onClick={() => void consent.deny()}>
          Cancel
        </Button>
        <Button size="lg" className="flex-1" onClick={() => void consent.approve(consent.userCode)}>
          {consent.userCode ? "Code matches · Allow" : "Allow"}
        </Button>
      </div>
    </div>
  );
}

export function McpConsentPage({
  api,
  appName,
  logo,
}: {
  api: McpConsentApi;
  appName: string;
  logo?: ReactNode;
}) {
  const requestId = usePageParams()?.get("request"),
    connection = useWebAuth();
  return (
    <AuthShell appName={appName} logo={logo} maxWidthClass="max-w-[420px]" showLegalFooter={false}>
      {requestId === undefined ? (
        <div className="flex justify-center py-8" role="status" aria-busy="true">
          <Spinner aria-label="Loading" />
        </div>
      ) : !requestId ? (
        <div className="flex flex-col items-center gap-2 text-center">
          <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
            No request found
          </h1>
          <p className="m-0 text-sm text-muted-foreground">
            Start a connection from your app or agent to continue.
          </p>
        </div>
      ) : !connection ? (
        <p role="status" className="m-0 text-center text-sm text-muted-foreground">
          Open this link in your browser to continue.
        </p>
      ) : (
        <ConsentCardBody
          key={requestId}
          api={api}
          authApi={connection.api}
          appName={appName}
          requestId={requestId}
        />
      )}
    </AuthShell>
  );
}
