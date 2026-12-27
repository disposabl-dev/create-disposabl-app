import type { ReactNode } from "react";
import { Button } from "../../ui";
import { AlertBanner } from "../../ui/_shared";
import type { AuthApi } from "../client";
import { useAccount } from "../hooks";

export const AuthAlert = ({ children }: { children: ReactNode }) => (
  <AlertBanner tone="destructive">{children}</AlertBanner>
);
export const AuthStatus = ({ children }: { children: ReactNode }) => (
  <AlertBanner tone="status">{children}</AlertBanner>
);

export function AccountActions({ api, onSignedOut }: { api: AuthApi; onSignedOut: () => void }) {
  const state = useAccount(api);
  return (
    <div className="flex flex-col gap-2">
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
      <SessionActions state={state} onSignedOut={onSignedOut} />
    </div>
  );
}

export function SessionActions({
  state,
  onSignedOut,
  children,
}: {
  state: ReturnType<typeof useAccount>;
  onSignedOut?: () => void;
  children?: ReactNode;
}) {
  if (state.confirmingDelete) {
    return (
      <div className="flex flex-col gap-3 rounded-xl border border-destructive/25 bg-destructive/5 p-3.5">
        <p className="m-0 text-xs leading-relaxed text-foreground">
          This permanently deletes your account and signs you out on all devices. Cancel active
          subscriptions with the billing provider first. Deleting your account won’t cancel them.
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            disabled={state.pending}
            onClick={state.cancelDeleteAccount}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="flex-1"
            disabled={state.pending}
            onClick={() => void state.deleteAccount(onSignedOut)}
          >
            {state.deletingAccount ? "Deleting…" : "Delete account"}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2.5">
      {children}
      <Button
        variant="outline"
        size="lg"
        className="w-full text-destructive hover:text-destructive"
        disabled={state.pending}
        onClick={() => void state.signOut(onSignedOut)}
      >
        {state.pending && !state.deletingAccount ? "Signing out…" : "Sign out"}
      </Button>
      {state.canDeleteAccount && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full text-destructive hover:text-destructive"
          disabled={state.pending}
          onClick={state.startDeleteAccount}
        >
          Delete account
        </Button>
      )}
    </div>
  );
}
