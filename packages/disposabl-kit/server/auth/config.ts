import { convexAuthProvider } from "@convex-dev/auth/server";

export function createAuthConfig(authenticationEnabled = true) {
  return { providers: authenticationEnabled ? [convexAuthProvider()] : [] };
}

export default createAuthConfig(true);
