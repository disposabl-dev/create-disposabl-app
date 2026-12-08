import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import * as prompts from "@clack/prompts";

const exec = promisify(execFile);
class PromptCancelled extends Error {}
const answer = v => { if (prompts.isCancel(v)) throw new PromptCancelled("Cancelled."); return v; };
const labels = {
  web: "Web", android: "Android", ios: "iOS", macos: "macOS", linux: "Linux", windows: "Windows",
  api: "API", mcp: "MCP", cli: "CLI", "typescript-sdk": "TypeScript SDK",
  "claude-plugin": "Claude Code plugin", "codex-plugin": "Codex plugin", authentication: "Authentication", payments: "Payments",
};

export function createTerminal() {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return {
    interactive,
    intro: resume => { if (interactive) prompts.intro(resume ? "Resume Exact setup" : "Create a Disposabl app with Exact"); },
    name: async validate => answer(await prompts.text({ message: "App name", placeholder: "my-app", validate: v => validate((v ?? "").trim()) })).trim(),
    async select(key, choices, defaults) {
      const isP = key === "platforms", selectable = isP ? choices.filter(v => v !== "web") : choices;
      const chosen = answer(await prompts.multiselect({
        message: isP ? "Choose additional platforms (Web is always enabled)" : `Choose ${key}`,
        options: selectable.map(value => ({ value, label: labels[value] ?? value })),
        initialValues: isP ? defaults.filter(v => v !== "web") : defaults, required: false,
      }));
      return isP ? ["web", ...chosen] : chosen;
    },
    progress: msg => interactive ? prompts.log.step(msg) : console.log(msg),
    async install(directory, config, signal) {
      const progress = interactive ? prompts.spinner() : null;
      if (interactive) {
        const names = ids => ids.map(id => labels[id] ?? id).join(", ") || "None";
        prompts.note(`App         ${basename(directory)}\nPlatforms   ${names(config.platforms)}\nFeatures    ${names(config.features)}`, "Project setup");
      }
      progress?.start("Installing project dependencies");
      try {
        await exec("bun", existsSync(join(directory, "bun.lock")) ? ["install", "--frozen-lockfile"] : ["install"], { cwd: directory, signal });
        progress?.stop("Project dependencies installed");
      } catch (error) { progress?.stop("Dependency installation failed"); throw error; }
    },
    complete(directory, linked) {
      const msg = `Created ${directory}\n\ncd ${basename(directory)}\nbun run dev${linked ? "\n\nTo deploy, commit your files and run git push -u origin main." : ""}`;
      if (interactive) prompts.outro(msg); else console.log(msg);
    },
    fail(error) {
      if (interactive) prompts.cancel(error.message); else console.error(error.message);
      return error instanceof PromptCancelled ? 130 : 1;
    },
  };
}
