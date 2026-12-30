import type { ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "../../ui";
import { AlertBanner } from "../../ui/_shared";
import type { AccountApi, DeleteAccountMutation } from "../client";
import { useAccount } from "../hooks";

const DEFAULT_DELETE_DESCRIPTION =
  "This permanently deletes your account and signs you out on all devices. Cancel active subscriptions with the billing provider first. Deleting your account won’t cancel them.";

export const AuthAlert = ({ children }: { children: ReactNode }) => (
  <AlertBanner tone="destructive">{children}</AlertBanner>
);
export const AuthStatus = ({ children }: { children: ReactNode }) => (
  <AlertBanner tone="status">{children}</AlertBanner>
);

export function AccountActions({
  api,
  onSignedOut,
  deleteAccount,
  confirmDelete = "inline",
  deleteTitle,
  deleteDescription,
}: {
  api: AccountApi;
  onSignedOut: () => void;
  deleteAccount?: DeleteAccountMutation;
  confirmDelete?: "inline" | "dialog";
  deleteTitle?: string;
  deleteDescription?: ReactNode;
}) {
  const state = useAccount(api, { deleteAccount });
  const showOuterError = Boolean(
    state.error && !(confirmDelete === "dialog" && state.confirmingDelete),
  );
  return (
    <div className="flex flex-col gap-2">
      {showOuterError && <AuthAlert>{state.error}</AuthAlert>}
      <SessionActions
        state={state}
        onSignedOut={onSignedOut}
        confirmDelete={confirmDelete}
        deleteTitle={deleteTitle}
        deleteDescription={deleteDescription}
      />
    </div>
  );
}

export function SessionActions({
  state,
  onSignedOut,
  confirmDelete = "inline",
  deleteTitle = "Delete account?",
  deleteDescription = DEFAULT_DELETE_DESCRIPTION,
  children,
}: {
  state: ReturnType<typeof useAccount>;
  onSignedOut?: () => void;
  confirmDelete?: "inline" | "dialog";
  deleteTitle?: string;
  deleteDescription?: ReactNode;
  children?: ReactNode;
}) {
  if (confirmDelete === "inline" && state.confirmingDelete) {
    return (
      <div className="flex flex-col gap-3 rounded-xl border border-destructive/25 bg-destructive/5 p-3.5">
        <p className="m-0 text-xs leading-relaxed text-foreground">{deleteDescription}</p>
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
        className={
          confirmDelete === "dialog" ? "w-full" : "w-full text-destructive hover:text-destructive"
        }
        disabled={state.pending}
        onClick={() => void state.signOut(onSignedOut)}
      >
        {state.pending && !state.deletingAccount ? "Signing out…" : "Sign out"}
      </Button>
      {state.canDeleteAccount &&
        (confirmDelete === "dialog" ? (
          <AlertDialog
            open={state.confirmingDelete}
            onOpenChange={(next) =>
              !state.pending && (next ? state.startDeleteAccount() : state.cancelDeleteAccount())
            }
          >
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-destructive hover:text-destructive"
              disabled={state.pending}
              onClick={state.startDeleteAccount}
            >
              Delete account
            </Button>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{deleteTitle}</AlertDialogTitle>
                <AlertDialogDescription>{deleteDescription}</AlertDialogDescription>
              </AlertDialogHeader>
              {state.deleteAccountError && <AuthAlert>{state.deleteAccountError}</AuthAlert>}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={state.pending} onClick={state.cancelDeleteAccount}>
                  Cancel
                </AlertDialogCancel>
                <AlertDialogAction
                  destructive
                  disabled={state.pending}
                  onClick={(event) => {
                    (
                      event as { preventOneHandler?: () => void } | undefined
                    )?.preventOneHandler?.();
                    void state.deleteAccount(onSignedOut);
                  }}
                >
                  {state.deletingAccount ? "Deleting…" : "Delete account"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-destructive hover:text-destructive"
            disabled={state.pending}
            onClick={state.startDeleteAccount}
          >
            Delete account
          </Button>
        ))}
    </div>
  );
}
