import project from "../disposabl.json";
import { resolveApp } from "../packages/disposabl-kit/one";

for (const target of resolveApp(project).targets) {
  if (target === "web") continue;
  await Bun.$`one build --target ${target === "ios" ? "ios-simulator" : target}`;
}
