import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const write = (path, data) => writeFileSync(new URL(path, import.meta.url), JSON.stringify(data));

// Only these reviewed files go into npm and the Convex provisioning action.
const skill = read("../skills/disposabl/SKILL.md");
const patch = "patches/@convex-dev+static-hosting+0.2.2.patch";
const patchText = read("template/" + patch);
if (createHash("sha256").update(patchText).digest("hex") !==
    "526cab12d8a9843f41108bb70a95faaed350038524f6e1e2dcace3a0489a4eb1") {
  throw new Error("Unexpected static-hosting patch. Verify the source before packing.");
}
write("assets.json", {
  [patch]: patchText,
  ".agents/skills/disposabl/SKILL.md": skill,
  ".claude/skills/disposabl/SKILL.md": skill,
});

const files = [
  "scripts/patch-native.mjs", "lib/server/functions.ts", "lib/server/http.ts", "lib/server/platforms.ts",
  "convex/auth.ts", "convex/auth.config.ts", "convex/users.ts", "convex/schema.ts",
  "convex/billing.ts", "convex/profile/internal.ts", "components/Account.tsx",
  "components/Checkout.tsx", "components/ApiKeys.tsx", "components/Session.tsx",
];
const templates = Object.fromEntries(files.map(path => [path, read("template/" + path)]));
write("templates.json", templates);
