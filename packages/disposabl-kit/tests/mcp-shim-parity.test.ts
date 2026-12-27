import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as shim from "../client/one-mcp-shim.web";

const KIT_DIR = resolve(import.meta.dir, "..");
const UI_DIR = join(KIT_DIR, "client/ui");
const APP_DIR = resolve(KIT_DIR, "../../apps/app");

describe("MCP shim parity & ./client/ui/* exports", () => {
  test("every one/ui import and member access in client/ui/*.tsx exists on one-mcp-shim.web.tsx", () => {
    const files = readdirSync(UI_DIR).filter((f) => f.endsWith(".tsx"));
    const missing: string[] = [];

    for (const file of files) {
      const src = readFileSync(join(UI_DIR, file), "utf8");
      const importMatch = src.match(/import\s*\{([^}]+)\}\s*from\s*["']one\/ui["']/);
      if (!importMatch) continue;

      const bindings = importMatch[1]!
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const [imported, local] = part.split(/\s+as\s+/).map((s) => s.trim());
          return { imported: imported!, local: local ?? imported! };
        });

      for (const { imported, local } of bindings) {
        const target = (shim as Record<string, unknown>)[imported];
        if (target === undefined) {
          missing.push(`${file}: missing export ${imported}`);
          continue;
        }
        const memberRe = new RegExp(`\\b${local}\\.([A-Za-z0-9_]+)\\b`, "g");
        for (const match of src.matchAll(memberRe)) {
          const member = match[1]!;
          if (typeof target !== "object" || target === null || !(member in target)) {
            missing.push(`${file}: missing member ${imported}.${member}`);
          }
        }
      }
    }

    expect(missing).toEqual([]);
  });

  test("Dialog hook shims match one/ui runtime contracts", () => {
    expect(shim.Dialog.useDialogPresentation()).toBe("card");
    const scrollIntoView = shim.Dialog.useDialogScrollIntoView();
    expect(typeof scrollIntoView).toBe("function");
    expect(() => scrollIntoView()).not.toThrow();
  });

  test("package.json exports resolve ./client/ui/utils and ./client/ui/*", () => {
    const pkg = JSON.parse(readFileSync(join(KIT_DIR, "package.json"), "utf8")) as {
      exports: Record<string, string>;
    };
    const keys = Object.keys(pkg.exports);
    const utilsIdx = keys.indexOf("./client/ui/utils");
    const wildcardIdx = keys.indexOf("./client/ui/*");
    expect(utilsIdx).toBeGreaterThan(-1);
    expect(wildcardIdx).toBeGreaterThan(utilsIdx);
    expect(pkg.exports["./client/ui/utils"]).toBe("./client/ui/utils.ts");
    expect(pkg.exports["./client/ui/*"]).toBe("./client/ui/*.tsx");
    expect(Bun.resolveSync("@disposabl/kit/client/ui/utils", APP_DIR)).toBe(
      join(UI_DIR, "utils.ts"),
    );
    expect(Bun.resolveSync("@disposabl/kit/client/ui/button", APP_DIR)).toBe(
      join(UI_DIR, "button.tsx"),
    );
  });

  test("Bun.build with MCP shim bundles barrel and subpath @disposabl/kit/client/ui imports", async () => {
    const shimPath = join(KIT_DIR, "client/one-mcp-shim.web.tsx");
    const virtualEntryId = "__mcp_shim_parity_fixture__.tsx";
    const virtualEntryCode = [
      `import { AlertDialog, Collapsible, Dialog, DropdownMenu, Field, Form, Input, Sheet, Spinner, Switch, Textarea, Toggle, ToggleGroup } from "@disposabl/kit/client/ui";`,
      `import { Button } from "@disposabl/kit/client/ui/button";`,
      `import { cn } from "@disposabl/kit/client/ui/utils";`,
      `export const components = [AlertDialog, Button, Collapsible, Dialog, DropdownMenu, Field, Form, Input, Sheet, Spinner, Switch, Textarea, Toggle, ToggleGroup, cn];`,
    ].join("\n");

    const result = await Bun.build({
      entrypoints: [virtualEntryId],
      target: "browser",
      format: "esm",
      plugins: [
        {
          name: "virtual-fixture",
          setup(b) {
            b.onResolve({ filter: /^__mcp_shim_parity_fixture__\.tsx$/ }, () => ({
              path: virtualEntryId,
              namespace: "fixture",
            }));
            b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
              contents: virtualEntryCode,
              loader: "tsx",
              resolveDir: APP_DIR,
            }));
          },
        },
        {
          name: "mcp-apps-one-shim",
          setup(b) {
            b.onResolve({ filter: /^one(\/ui)?$/ }, () => ({ path: shimPath }));
            b.onResolve({ filter: /^one\/jsx(-dev)?-runtime$/ }, ({ path }) => ({
              path: Bun.resolveSync(path.replace(/^one\//, "react/"), APP_DIR),
            }));
          },
        },
      ],
    });

    expect(result.logs.filter((l) => l.level === "error")).toEqual([]);
    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThan(0);
  });
});
