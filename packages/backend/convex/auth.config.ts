import { createAuthConfig } from "@disposabl/kit/server/auth/config";
import { authenticationEnabled } from "./features";

export default createAuthConfig(authenticationEnabled);
