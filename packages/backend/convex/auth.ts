import { desktopAuth } from "@disposabl/kit/server/auth/desktop";
import { setupAuth, checkProvider } from "@disposabl/kit/server/auth/setup";
import { components, internal } from "./_generated/api";
import { env } from "./_generated/server";
import { authenticationEnabled } from "./features";
import { mutation, query } from "./functions";
import { desktopRequest } from "./machines";

export { createUser } from "@disposabl/kit/server/auth/setup";
export const onSignIn = checkProvider(env, { enabled: authenticationEnabled });
export const {
  providers,
  account,
  signOut,
  refreshSession,
  isAuthenticated,
  signUpWithUsernamePassword,
  signInWithUsernamePassword,
  changePassword,
  startSignInWithGoogle,
  completeSignInWithGoogle,
  startSignInWithApple,
  completeSignInWithApple,
} = setupAuth(components, internal.auth, env, { enabled: authenticationEnabled });

export const { startDesktop, desktopStatus, approveDesktop, takeDesktop } = desktopAuth(
  desktopRequest,
  { mutation, query },
  authenticationEnabled,
);
