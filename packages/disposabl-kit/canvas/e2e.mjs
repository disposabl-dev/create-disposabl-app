import {
  DEFAULT_SESSION_ID,
  deleteFlow,
  ensureCanvasDirs,
  readInstance,
  resolveCanvasPaths,
  sanitizeSessionId,
  upsertFlowStep,
  writeObjectBlob,
} from "./store.mjs";

const LIGHT_NODES_SCRIPT = `(() => {
  const out = [];
  const q = 'button,a,input,textarea,select,[role="button"],[role="tab"],[role="dialog"],[data-testid],h1,h2,h3,form';
  const seen = new Set();
  for (const el of document.querySelectorAll(q)) {
    if (out.length >= 250) break;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const x = Math.round(r.left + window.scrollX);
    const y = Math.round(r.top + window.scrollY);
    const w = Math.round(r.width);
    const h = Math.round(r.height);
    const key = x + ':' + y + ':' + w + ':' + h;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.textContent || '')
      .trim()
      .replace(/\\s+/g, ' ')
      .slice(0, 80);
    out.push({
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      testID: el.getAttribute('data-testid') || el.getAttribute('data-test-id') || null,
      selector: el.id ? '#' + el.id : el.tagName.toLowerCase(),
      label: label || null,
      rect: { x, y, w, h },
    });
  }
  return {
    contentWidth: Math.max(document.documentElement.scrollWidth || 0, window.innerWidth || 0),
    contentHeight: Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0, window.innerHeight || 0),
    nodes: out,
  };
})()`;

/**
 * Discover the running Disposabl Canvas server URL for this repo/worktree.
 */
export function discoverCanvasUrl(opts = {}) {
  if (typeof opts.canvasUrl === "string" && opts.canvasUrl.trim()) {
    return opts.canvasUrl.trim().replace(/\/+$/, "");
  }
  if (process.env.DISPOSABL_CANVAS_URL?.trim()) {
    return process.env.DISPOSABL_CANVAS_URL.trim().replace(/\/+$/, "");
  }
  try {
    const paths = resolveCanvasPaths(opts.appId ?? null, opts.cwd ?? process.cwd());
    const inst = readInstance(paths);
    if (inst?.url) return String(inst.url).replace(/\/+$/, "");
  } catch {
    /* ignore */
  }
  return null;
}

function inferPngCssDimensions(pngBuf, dpr = 1, fallbackW = 1440, fallbackH = 900) {
  if (
    Buffer.isBuffer(pngBuf) &&
    pngBuf.length >= 24 &&
    pngBuf[0] === 0x89 &&
    pngBuf[1] === 0x50 &&
    pngBuf[2] === 0x4e &&
    pngBuf[3] === 0x47
  ) {
    const pxW = pngBuf.readUInt32BE(16);
    const pxH = pngBuf.readUInt32BE(20);
    const scale = dpr > 0 ? dpr : 1;
    if (pxW > 0 && pxH > 0) {
      return { width: Math.round(pxW / scale), height: Math.round(pxH / scale) };
    }
  }
  return { width: fallbackW, height: fallbackH };
}

/**
 * Create a Playwright / agent E2E flow recorder that pushes named multi-step journeys
 * and edge states (empty, populated, validation errors, checkout, onboarding) directly
 * into the running Disposabl Canvas board (with automatic offline store fallback).
 */
export function createCanvasFlowRecorder(opts = {}) {
  const flowName = String(opts.flowName || opts.flowId || "E2E Flow").trim();
  const flowId = sanitizeSessionId(opts.flowId || flowName, "e2e-flow");
  const bestEffort = opts.bestEffort !== false;
  const offlineFallback = opts.offlineFallback !== false;
  const defaultTarget = opts.target || "web-desktop";
  const defaultTheme = opts.theme === "dark" ? "dark" : "light";
  const defaultOrientation =
    opts.orientation || (defaultTarget === "web-desktop" ? "landscape" : "portrait");
  const defaultSessionId = opts.sessionId || DEFAULT_SESSION_ID;
  const source = opts.source || "e2e";
  let resetPending = opts.resetOnStart !== false;
  let stepCounter = 0;
  const recordedSteps = [];

  const getPaths = () => resolveCanvasPaths(opts.appId ?? null, opts.cwd ?? process.cwd());

  const pushPayload = async (payload, pngBuf) => {
    const canvasUrl = discoverCanvasUrl(opts);
    if (canvasUrl) {
      try {
        const res = await fetch(`${canvasUrl}/api/flows/step`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const data = await res.json();
          resetPending = false;
          return { ok: true, transport: "http", flow: data.flow };
        }
        if (!offlineFallback) {
          const txt = await res.text().catch(() => "");
          throw new Error(`Canvas flow step failed (HTTP ${res.status}): ${txt}`);
        }
      } catch (err) {
        if (!offlineFallback) {
          if (bestEffort)
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
          throw err;
        }
      }
    }

    if (!offlineFallback) {
      const msg = "No running Disposabl Canvas server found.";
      if (bestEffort) return { ok: false, error: msg };
      throw new Error(msg);
    }

    try {
      const paths = getPaths();
      ensureCanvasDirs(paths);
      const frameBlob = writeObjectBlob(paths, pngBuf, "png");
      let nodesFile = null;
      if (Array.isArray(payload.nodes)) {
        const nodesBlob = writeObjectBlob(
          paths,
          Buffer.from(JSON.stringify(payload.nodes), "utf8"),
          "json",
        );
        nodesFile = nodesBlob.fileName;
      }
      const dims = inferPngCssDimensions(
        pngBuf,
        payload.dpr || 1,
        payload.viewportWidth || 1440,
        payload.viewportHeight || 900,
      );
      const flow = upsertFlowStep(paths, {
        flowId,
        flowName,
        source,
        resetFlow: payload.resetFlow,
        step: {
          id: payload.stepId,
          label: payload.label,
          stateLabel: payload.stateLabel,
          route: payload.route,
          target: payload.target,
          theme: payload.theme,
          orientation: payload.orientation,
          sessionId: payload.sessionId,
          frameHash: frameBlob.hash,
          frameFile: frameBlob.fileName,
          nodesFile,
          viewportWidth: payload.viewportWidth || dims.width,
          viewportHeight: payload.viewportHeight || dims.height,
          contentWidth: payload.contentWidth || dims.width,
          contentHeight: payload.contentHeight || dims.height,
          scrollable:
            typeof payload.scrollable === "boolean"
              ? payload.scrollable
              : (payload.contentHeight || dims.height) >
                (payload.viewportHeight || dims.height) + 24,
        },
      });
      resetPending = false;
      return { ok: true, transport: "store", flow };
    } catch (err) {
      if (bestEffort) return { ok: false, error: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  };

  /**
   * Capture a Playwright Page as the next step in this Canvas flow.
   */
  const capture = async (page, label, stepOpts = {}) => {
    try {
      const idx = ++stepCounter;
      const stepLabel = String(label || `Step ${idx}`).trim();
      const fullPage = Boolean(stepOpts.fullPage);
      const pngBuf = await page.screenshot({
        type: "png",
        fullPage,
        animations: "disabled",
      });
      const vp = page.viewportSize?.() || { width: 1440, height: 900 };
      const dpr = await page.evaluate(() => window.devicePixelRatio || 1).catch(() => 1);
      const route =
        stepOpts.route ||
        (() => {
          try {
            return new URL(page.url()).pathname.replace(/\/+$/, "") || "/";
          } catch {
            return "/";
          }
        })();
      const dom = await page
        .evaluate(LIGHT_NODES_SCRIPT)
        .catch(() => ({ contentWidth: vp.width, contentHeight: vp.height, nodes: [] }));
      const dims = inferPngCssDimensions(
        pngBuf,
        dpr,
        vp.width,
        fullPage ? dom.contentHeight : vp.height,
      );

      const payload = {
        flowId,
        flowName,
        source,
        resetFlow: stepOpts.resetFlow ?? resetPending,
        stepId: stepOpts.stepId || `step_${idx}`,
        label: stepLabel,
        stateLabel: stepOpts.stateLabel || null,
        route,
        target: stepOpts.target || defaultTarget,
        theme: stepOpts.theme || defaultTheme,
        orientation: stepOpts.orientation || defaultOrientation,
        sessionId: stepOpts.sessionId || defaultSessionId,
        dpr,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        contentWidth: dims.width,
        contentHeight: dims.height,
        scrollable: dims.height > vp.height + 24,
        screenshotBase64: pngBuf.toString("base64"),
        nodes: dom.nodes,
      };
      const result = await pushPayload(payload, pngBuf);
      if (result.ok) recordedSteps.push({ stepId: payload.stepId, label: stepLabel, route });
      return result;
    } catch (err) {
      if (bestEffort) return { ok: false, error: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  };

  /**
   * Push a raw PNG Buffer (e.g. from native/agent screenshots) as a step in this Canvas flow.
   */
  const captureBuffer = async (pngBuffer, meta = {}) => {
    try {
      const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
      const idx = ++stepCounter;
      const stepLabel = String(meta.label || `Step ${idx}`).trim();
      const dpr = Number(meta.dpr) > 0 ? Number(meta.dpr) : 1;
      const dims = inferPngCssDimensions(
        buf,
        dpr,
        Number(meta.viewportWidth) || 1440,
        Number(meta.viewportHeight) || 900,
      );
      const vpW = Number(meta.viewportWidth) || dims.width;
      const vpH = Number(meta.viewportHeight) || dims.height;
      const payload = {
        flowId,
        flowName,
        source,
        resetFlow: meta.resetFlow ?? resetPending,
        stepId: meta.stepId || `step_${idx}`,
        label: stepLabel,
        stateLabel: meta.stateLabel || null,
        route: meta.route || "/",
        target: meta.target || defaultTarget,
        theme: meta.theme || defaultTheme,
        orientation: meta.orientation || defaultOrientation,
        sessionId: meta.sessionId || defaultSessionId,
        dpr,
        viewportWidth: vpW,
        viewportHeight: vpH,
        contentWidth: Number(meta.contentWidth) || dims.width,
        contentHeight: Number(meta.contentHeight) || dims.height,
        scrollable:
          typeof meta.scrollable === "boolean"
            ? meta.scrollable
            : (Number(meta.contentHeight) || dims.height) > vpH + 24,
        screenshotBase64: buf.toString("base64"),
        ...(Array.isArray(meta.nodes) ? { nodes: meta.nodes } : {}),
      };
      const result = await pushPayload(payload, buf);
      if (result.ok)
        recordedSteps.push({ stepId: payload.stepId, label: stepLabel, route: payload.route });
      return result;
    } catch (err) {
      if (bestEffort) return { ok: false, error: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  };

  /**
   * Remove this flow from the Canvas board.
   */
  const reset = async () => {
    resetPending = true;
    stepCounter = 0;
    recordedSteps.length = 0;
    const canvasUrl = discoverCanvasUrl(opts);
    if (canvasUrl) {
      try {
        await fetch(`${canvasUrl}/api/flows/${encodeURIComponent(flowId)}`, {
          method: "DELETE",
          signal: AbortSignal.timeout(5000),
        });
        return { ok: true };
      } catch {
        /* fall through to store */
      }
    }
    if (offlineFallback) {
      try {
        deleteFlow(getPaths(), flowId);
        return { ok: true };
      } catch (err) {
        if (bestEffort)
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        throw err;
      }
    }
    return { ok: true };
  };

  return {
    flowId,
    flowName,
    capture,
    captureBuffer,
    reset,
    getSteps: () => [...recordedSteps],
  };
}

/**
 * Convenience one-liner for pushing a single edge state (e.g. empty, populated, validation error)
 * from a Playwright test or agent verification script into Disposabl Canvas.
 */
export async function captureCanvasStep(page, opts = {}) {
  const recorder = createCanvasFlowRecorder({
    flowId: opts.flowId || "edge-states",
    flowName: opts.flowName || "Edge States",
    appId: opts.appId,
    cwd: opts.cwd,
    canvasUrl: opts.canvasUrl,
    target: opts.target,
    theme: opts.theme,
    orientation: opts.orientation,
    sessionId: opts.sessionId,
    source: opts.source || "e2e",
    resetOnStart: Boolean(opts.resetFlow),
    bestEffort: opts.bestEffort,
    offlineFallback: opts.offlineFallback,
  });
  return recorder.capture(page, opts.label || opts.stateLabel || "Captured state", {
    stepId: opts.stepId,
    stateLabel: opts.stateLabel,
    route: opts.route,
    fullPage: opts.fullPage,
    resetFlow: Boolean(opts.resetFlow),
  });
}
