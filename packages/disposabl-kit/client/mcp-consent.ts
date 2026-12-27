import type { McpServer } from "@convex-dev/mcp";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import type { ApiFromModules } from "convex/server";
import { useState } from "react";

type McpApi = ApiFromModules<{ mcp: ReturnType<McpServer["api"]> }>["mcp"];
export type McpConsentApi = Pick<McpApi, "getAuthRequest" | "authorize">;
export type McpConsentStatus =
  "loading" | "expired" | "signed-out" | "ready" | "submitting" | "complete";

function resolveOAuthRedirectUrl(redirectUrl: string): string {
  try {
    const url = new URL(redirectUrl),
      iss = url.searchParams.get("iss");
    if (
      iss &&
      /\.convex\.site$/i.test(new URL(iss).hostname) &&
      window.location.protocol === "https:" &&
      !/\.convex\.site$/i.test(window.location.hostname)
    ) {
      url.searchParams.set("iss", window.location.origin);
      return url.toString();
    }
  } catch {
    /* leave untouched */
  }
  return redirectUrl;
}

export function useMcpConsent({ api, requestId }: { api: McpConsentApi; requestId: string }) {
  const request = useQuery(api.getAuthRequest, { requestId }),
    authorize = useAction(api.authorize),
    { isAuthenticated, isLoading } = useConvexAuth();
  const [submission, setSubmission] = useState<"idle" | "pending" | "failed" | "complete">("idle");
  async function decide(approve: boolean, userCode?: string) {
    setSubmission("pending");
    try {
      const { redirectUrl } = await authorize({ requestId, approve, userCode });
      if (redirectUrl === null) {
        setSubmission("complete");
        return;
      }
      window.location.assign(resolveOAuthRedirectUrl(redirectUrl));
    } catch {
      setSubmission("failed");
    }
  }
  const status: McpConsentStatus =
    submission === "complete"
      ? "complete"
      : submission === "pending"
        ? "submitting"
        : request === undefined
          ? "loading"
          : !request || request.status !== "pending"
            ? "expired"
            : isLoading
              ? "loading"
              : !isAuthenticated
                ? "signed-out"
                : "ready";
  return {
    status,
    clientName: request?.clientName || "This app",
    scopes: request?.scopes.map((s) => s.description || s.name) ?? [],
    userCode: request?.userCode,
    error: submission === "failed" ? "Couldn’t complete this request. Try again." : undefined,
    approve: (confirmedCode?: string) => decide(true, confirmedCode),
    deny: () => decide(false),
  };
}
