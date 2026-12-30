import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
  Textarea,
} from "../../client/ui";

type Theme = "light" | "dark";
type TargetInfo = {
  id: string;
  label: string;
  shortLabel: string;
  engine: "web" | "peach";
  orientations: string[];
  locked: boolean;
};
type VariantFrame = {
  target: string;
  theme: Theme;
  orientation: string;
  sessionId: string;
  frameFile: string;
  nodesFile: string | null;
  viewportWidth: number;
  viewportHeight: number;
  contentWidth: number;
  contentHeight: number;
  scrollable: boolean;
  hasDeviceFrame?: boolean;
};
type ScreenInfo = {
  id: string;
  label: string;
  route: string;
  sourceFile: string | null;
  variants: Record<string, VariantFrame>;
};
type DomNode = {
  tag: string;
  selector: string;
  label: string | null;
  source: string | null;
  rect: { x: number; y: number; w: number; h: number };
};
type CommentItem = {
  id: string;
  screenId: string;
  route: string;
  sourceFile: string | null;
  sourceLocation: string | null;
  target: string;
  theme: Theme;
  orientation: string;
  sessionId: string;
  xPct: number;
  yPct: number;
  selector: string | null;
  label: string | null;
  interactionState?: string | null;
  body: string;
  author: "user" | "agent";
  status: "open" | "resolved";
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
};
type SandboxState = {
  localSandbox: boolean;
  signedIn: boolean;
  connected: boolean;
  connecting: boolean;
  sandboxRunning: boolean;
  mobileUnlocked: boolean;
  disconnectedReason: "stopped" | "credits" | null;
  error: string | null;
  browserUrl: string | null;
  billingUrl: string;
};
type ViewState = {
  seq: number;
  target?: string | null;
  theme?: Theme | null;
  orientation?: string | null;
  sessionId?: string | null;
  tool?: "browse" | "comment" | null;
  route?: string | null;
  live?: boolean | null;
};
type ApiState = {
  snapshot: {
    appId: string;
    appName: string;
    appFingerprint?: string;
    branch: string;
    headSha: string;
    objectsDir?: string;
    syncedAt?: string | null;
    targets: TargetInfo[];
    sessions: {
      id: string;
      label: string;
      hasSession: boolean;
      email?: string | null;
      fingerprint?: string;
    }[];
    screens: ScreenInfo[];
    warnings: string[];
  };
  comments: CommentItem[];
  sandbox: SandboxState;
  view?: ViewState;
  viewEvents?: ViewState[];
  devUrl: string | null;
  syncing: boolean;
  syncError: string | null;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const tryReloadOnStaleToken = (): boolean => {
  if (typeof window === "undefined" || !LOOPBACK_HOSTS.has(window.location.hostname)) return false;
  try {
    const now = Date.now();
    const last = Number(window.sessionStorage.getItem("disposabl_canvas_401_reload") || 0);
    if (now - last > 8_000) {
      window.sessionStorage.setItem("disposabl_canvas_401_reload", String(now));
      window.location.reload();
      return true;
    }
  } catch {
    // Storage blocked (e.g. strict privacy mode) — never enter an unbounded reload loop.
    return false;
  }
  return false;
};

class ApiError extends Error {
  status: number;
  code?: string;
  canManualLogin?: boolean;
  constructor(message: string, status: number, code?: string, canManualLogin?: boolean) {
    super(message);
    this.status = status;
    this.code = code;
    this.canManualLogin = canManualLogin;
  }
}

const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const tok = (window as unknown as { __CANVAS_TOKEN__?: string }).__CANVAS_TOKEN__;
  const res = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(tok ? { "X-Canvas-Token": tok } : {}),
    },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    const reloading = tryReloadOnStaleToken();
    throw new ApiError(
      reloading
        ? "Canvas session refreshed — reconnecting…"
        : "Canvas session expired — reload this tab to reconnect.",
      401,
    );
  }
  if (!res.ok) {
    throw new ApiError(
      data.error || `HTTP ${res.status}`,
      res.status,
      typeof data.code === "string" ? data.code : undefined,
      Boolean(data.canManualLogin),
    );
  }
  return data as T;
};

const variantKey = (target: string, theme: Theme, orient: string, sessionId: string) =>
  sessionId && sessionId !== "signed-out"
    ? `${target}:${theme}:${orient}@${sessionId}`
    : `${target}:${theme}:${orient}`;

function PlatformIcon({ id }: { id: string }) {
  const p = {
    width: 15,
    height: 15,
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (id === "web-desktop")
    return (
      <svg {...p}>
        <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.8" />
        <path d="M6.5 16.5h7M10 14v2.5" />
      </svg>
    );
  if (id === "web-mobile")
    return (
      <svg {...p}>
        <rect x="5.5" y="2.5" width="9" height="15" rx="2" />
        <circle cx="10" cy="14.6" r="0.8" fill="currentColor" />
      </svg>
    );
  if (id === "ios")
    return (
      <svg {...p}>
        <rect x="5" y="2" width="10" height="16" rx="2.4" />
        <path d="M8.5 4.2h3" />
      </svg>
    );
  if (id === "ios-duo")
    return (
      <svg {...p}>
        <rect x="2.5" y="3" width="7" height="14" rx="1.5" />
        <rect x="10.5" y="3" width="7" height="14" rx="1.5" />
      </svg>
    );
  return (
    <svg {...p}>
      <rect x="5" y="2.5" width="10" height="15" rx="2" />
      <circle cx="10" cy="4.8" r="0.7" fill="currentColor" />
    </svg>
  );
}

function ExpandCollapseIcon({ expanded, size = 15 }: { expanded: boolean; size?: number }) {
  const p = {
    width: size,
    height: size,
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  return expanded ? (
    <svg {...p}>
      <path d="M6.5 4.5 10 8l3.5-3.5" />
      <path d="M6.5 15.5 10 12l3.5 3.5" />
      <path d="M4 10h12" />
    </svg>
  ) : (
    <svg {...p}>
      <path d="M6.5 7.5 10 4l3.5 3.5" />
      <path d="M6.5 12.5 10 16l3.5-3.5" />
      <path d="M4 10h12" />
    </svg>
  );
}

function CanvasApp() {
  const [data, setData] = useState<ApiState | null>(null);
  const [target, setTarget] = useState("web-desktop");
  const [theme, setTheme] = useState<Theme>(() =>
    window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark",
  );
  const [orientation, setOrientation] = useState("landscape");
  const [sessionId, setSessionId] = useState("signed-out");
  const [tool, setTool] = useState<"browse" | "comment">("browse");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sandboxModalOpen, setSandboxModalOpen] = useState(false);
  const [pendingMobileTarget, setPendingMobileTarget] = useState<string | null>(null);
  const [liveCard, setLiveCard] = useState<{
    screenId: string;
    url: string;
    width: number;
    height: number;
  } | null>(null);
  const [composer, setComposer] = useState<{
    screen: ScreenInfo;
    xPct: number;
    yPct: number;
    selector: string | null;
    label: string | null;
    sourceLocation: string | null;
    liveInteractive?: boolean;
  } | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [draftInteractionState, setDraftInteractionState] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [hoverNode, setHoverNode] = useState<{ screenId: string; node: DomNode } | null>(null);
  const [nodesCache, setNodesCache] = useState<Record<string, DomNode[]>>({});
  const [expandedScreens, setExpandedScreens] = useState<Record<string, boolean>>({});
  const [view, setView] = useState({ zoom: 0.72, x: 48, y: 88 });
  const zoom = view.zoom;
  const mainRef = useRef<HTMLElement | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [sessionFallback, setSessionFallback] = useState<{
    message: string;
    canManualLogin: boolean;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const dragRef = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null);
  const screenCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastViewSeqRef = useRef(0);
  const viewDefaultsRef = useRef({ target, orientation, theme, sessionId });
  viewDefaultsRef.current = { target, orientation, theme, sessionId };
  const pendingViewRef = useRef<{
    route: string;
    live: boolean | null;
    target: string;
    orientation: string;
    theme: Theme;
    sessionId: string;
  } | null>(null);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const el = mainRef.current;
    const fx = cx ?? (el ? el.clientWidth / 2 : window.innerWidth / 2);
    const fy = cy ?? (el ? el.clientHeight / 2 : window.innerHeight / 2);
    setView((v) => {
      const nextZoom = Math.max(0.15, Math.min(2.5, v.zoom * factor));
      if (nextZoom === v.zoom) return v;
      const ratio = nextZoom / v.zoom;
      return {
        zoom: nextZoom,
        x: fx - (fx - v.x) * ratio,
        y: fy - (fy - v.y) * ratio,
      };
    });
  }, []);

  const resetView = useCallback(() => {
    const el = mainRef.current;
    const availH = (el ? el.clientHeight : window.innerHeight) - 168;
    const baseH = target === "web-desktop" ? 900 : 844;
    const fitZoom = Math.max(0.25, Math.min(0.85, availH / (baseH + 40)));
    setView({ zoom: fitZoom, x: 48, y: 76 });
  }, [target]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const exitLiveCard = useCallback(() => {
    setLiveCard((prev) => {
      if (prev)
        void api("/api/live", { method: "POST", body: JSON.stringify({ active: false }) }).catch(
          () => {},
        );
      return null;
    });
  }, []);

  const focusScreen = useCallback(
    (routeOrId: string, screensOverride?: ScreenInfo[]) => {
      const list = screensOverride ?? data?.snapshot.screens ?? [];
      const match = list.find((s) => s.route === routeOrId || s.id === routeOrId);
      if (!match) return false;
      const el = screenCardRefs.current[match.id];
      if (!el) return false;
      const viewportW = mainRef.current?.clientWidth || window.innerWidth;
      setView((v) => ({
        ...v,
        x: Math.round(viewportW / 2 - (el.offsetLeft + el.offsetWidth / 2) * v.zoom),
        y: Math.round(88 - el.offsetTop * v.zoom),
      }));
      return true;
    },
    [data],
  );

  const openLiveForScreen = useCallback(
    async (
      screen: ScreenInfo,
      frame: VariantFrame | null,
      overrides?: { target?: string; orientation?: string },
    ) => {
      const tgt = overrides?.target ?? target;
      const orient = overrides?.orientation ?? orientation;
      try {
        const res = await api<{ liveKind: string; interactive: boolean; liveUrl: string | null }>(
          "/api/dev-server/ensure",
          {
            method: "POST",
            body: JSON.stringify({ target: tgt, orientation: orient }),
          },
        );
        if (res.liveKind === "remote-sandbox" && res.liveUrl) {
          if (/^https?:\/\//i.test(res.liveUrl)) {
            window.open(res.liveUrl, "_blank", "noopener,noreferrer");
          }
          return true;
        }
        if (!res.interactive || !res.liveUrl) {
          showToast("Interactive mode unavailable for this platform.");
          return false;
        }
        const liveUrl =
          res.liveKind === "web"
            ? `${res.liveUrl.replace(/\/+$/, "")}${screen.route}`
            : res.liveUrl;
        const fallbackW = tgt === "web-desktop" ? 1440 : orient === "landscape" ? 844 : 390;
        const fallbackH = tgt === "web-desktop" ? 900 : orient === "landscape" ? 390 : 844;
        setHoverNode(null);
        setLiveCard({
          screenId: screen.id,
          url: liveUrl,
          width: frame?.viewportWidth || fallbackW,
          height: frame?.viewportHeight || fallbackH,
        });
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed starting live preview");
        return false;
      }
    },
    [target, orientation, showToast],
  );

  const loadState = useCallback(async () => {
    try {
      const next = await api<ApiState>("/api/state");
      setData(next);
      const events =
        Array.isArray(next.viewEvents) && next.viewEvents.length
          ? next.viewEvents.filter((ev) => ev.seq > lastViewSeqRef.current)
          : next.view && next.view.seq > lastViewSeqRef.current
            ? [next.view]
            : [];
      if (events.length > 0) {
        const cur = viewDefaultsRef.current;
        let nextTarget = cur.target;
        let nextOrient = cur.orientation;
        let nextTheme = cur.theme;
        let nextSession = cur.sessionId;
        let targetChanged = false;
        let themeChanged = false;
        let orientChanged = false;
        let sessionChanged = false;
        let nextTool: "browse" | "comment" | null = null;
        let nextRoute: string | null = null;
        let nextLive: boolean | null = null;
        let shouldExitLive = false;
        for (const ev of events) {
          lastViewSeqRef.current = Math.max(lastViewSeqRef.current, ev.seq);
          if (ev.target) {
            nextTarget = ev.target;
            targetChanged = true;
          }
          if (ev.theme) {
            nextTheme = ev.theme;
            themeChanged = true;
          }
          if (ev.orientation) {
            nextOrient = ev.orientation;
            orientChanged = true;
          }
          if (ev.sessionId) {
            nextSession = ev.sessionId;
            sessionChanged = true;
          }
          if (ev.tool) nextTool = ev.tool;
          if (ev.route) {
            // Keep each `live` action scoped to its own route update
            nextRoute = ev.route;
            nextLive = ev.live !== undefined && ev.live !== null ? ev.live : null;
            if (ev.live === false) shouldExitLive = true;
          } else if (ev.live === false) {
            nextLive = false;
            shouldExitLive = true;
          } else if (ev.live === true && nextRoute) {
            nextLive = true;
          }
        }
        if (targetChanged) setTarget(nextTarget);
        if (themeChanged) setTheme(nextTheme);
        if (orientChanged) setOrientation(nextOrient);
        if (sessionChanged) setSessionId(nextSession);
        if (nextTool) setTool(nextTool);
        if (shouldExitLive || nextLive === false) exitLiveCard();
        if (nextRoute) {
          pendingViewRef.current = {
            route: nextRoute,
            live: nextLive,
            target: nextTarget,
            orientation: nextOrient,
            theme: nextTheme,
            sessionId: nextSession,
          };
        }
      }
      return next;
    } catch {
      return null;
    }
  }, [exitLiveCard]);

  useEffect(() => {
    const pending = pendingViewRef.current;
    if (!pending || !data) return;
    pendingViewRef.current = null;
    focusScreen(pending.route, data.snapshot.screens);
    if (pending.live === true) {
      const match = data.snapshot.screens.find(
        (s) => s.route === pending.route || s.id === pending.route,
      );
      if (match) {
        const key = variantKey(
          pending.target,
          pending.theme,
          pending.orientation,
          pending.sessionId,
        );
        void openLiveForScreen(match, match.variants[key] ?? null, {
          target: pending.target,
          orientation: pending.orientation,
        });
      }
    }
  }, [data, focusScreen, openLiveForScreen]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    void loadState();
    const t = setInterval(() => void loadState(), 2000);
    return () => clearInterval(t);
  }, [loadState]);

  const activeTargetInfo = useMemo(
    () => data?.snapshot.targets.find((t) => t.id === target) ?? data?.snapshot.targets[0] ?? null,
    [data, target],
  );

  useEffect(() => {
    if (!activeTargetInfo) return;
    if (!activeTargetInfo.orientations.includes(orientation)) {
      setOrientation(activeTargetInfo.orientations[0] || "portrait");
    }
  }, [activeTargetInfo, orientation]);

  const effectiveSessionId = activeTargetInfo?.engine === "peach" ? "signed-out" : sessionId;

  useEffect(() => {
    const onUnload = () => {
      if (liveCard) {
        const tok = (window as unknown as { __CANVAS_TOKEN__?: string }).__CANVAS_TOKEN__;
        void fetch("/api/live", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(tok ? { "X-Canvas-Token": tok } : {}),
          },
          body: JSON.stringify({ active: false }),
          keepalive: true,
        }).catch(() => {});
      }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [liveCard]);

  const triggerSync = useCallback(
    async (
      opts: {
        fresh?: boolean;
        targetOverride?: string;
        orientOverride?: string;
        themeOverride?: Theme;
        sessionOverride?: string;
      } = {},
    ) => {
      const tgt = opts.targetOverride ?? target;
      const th = opts.themeOverride ?? theme;
      const or = opts.orientOverride ?? orientation;
      const tgtInfo = data?.snapshot.targets.find((t) => t.id === tgt);
      const sid =
        tgtInfo?.engine === "peach" ? "signed-out" : (opts.sessionOverride ?? effectiveSessionId);
      try {
        await api("/api/sync", {
          method: "POST",
          body: JSON.stringify({
            fresh: Boolean(opts.fresh),
            targets: [tgt],
            theme: th,
            themes: [th],
            orientations: [or],
            sessionId: sid,
          }),
        });
        await loadState();
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Sync failed");
      }
    },
    [data, target, theme, orientation, effectiveSessionId, loadState, showToast],
  );

  // Auto-sync active slice if missing from cache (when unlocked)
  const lastAutoSyncRef = useRef("");
  useEffect(() => {
    if (!data || data.syncing || !activeTargetInfo || activeTargetInfo.locked) return;
    const activeSession = data.snapshot.sessions.find((s) => s.id === effectiveSessionId);
    if (activeSession && !activeSession.hasSession) return;
    const vk = variantKey(activeTargetInfo.id, theme, orientation, effectiveSessionId);
    const needed =
      activeTargetInfo.engine === "peach"
        ? data.snapshot.screens.slice(0, 1)
        : data.snapshot.screens;
    const missing = needed.some((s) => !s.variants[vk]);
    const sig = `${vk}|${data.snapshot.screens.length}|${data.snapshot.appFingerprint || ""}|${activeSession?.fingerprint || ""}`;
    if (missing && lastAutoSyncRef.current !== sig) {
      lastAutoSyncRef.current = sig;
      void triggerSync({ sessionOverride: effectiveSessionId });
    }
  }, [data, activeTargetInfo, theme, orientation, effectiveSessionId, triggerSync]);

  // Preload DOM nodes for inspect mode
  useEffect(() => {
    if (tool !== "comment" || !data) return;
    const vk = variantKey(target, theme, orientation, effectiveSessionId);
    for (const s of data.snapshot.screens) {
      const f = s.variants[vk]?.nodesFile;
      if (f && !nodesCache[f]) {
        const tok = (window as unknown as { __CANVAS_TOKEN__?: string }).__CANVAS_TOKEN__;
        fetch(
          `/api/objects/${encodeURIComponent(f)}`,
          tok ? { headers: { "X-Canvas-Token": tok } } : undefined,
        )
          .then((r) => (r.ok ? r.json() : []))
          .then((nodes) =>
            setNodesCache((prev) => ({ ...prev, [f]: Array.isArray(nodes) ? nodes : [] })),
          )
          .catch(() => {});
      }
    }
  }, [tool, data, target, theme, orientation, effectiveSessionId, nodesCache]);

  // Native non-passive wheel & Safari gesture handlers for smooth cursor-anchored zoom and pan
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const clampedDy =
          Math.abs(dy) >= 40 && Number.isInteger(dy)
            ? Math.sign(dy) * 24
            : Math.max(-40, Math.min(40, dy));
        zoomAt(Math.exp(-clampedDy * 0.01), cx, cy);
      } else if (e.shiftKey && dx === 0) {
        setView((v) => ({ ...v, x: v.x - dy }));
      } else {
        setView((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
      }
    };
    const blockBrowserZoom = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    type SafariGestureEvent = Event & { scale?: number; clientX?: number; clientY?: number };
    let gestureScale = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      const s = (e as SafariGestureEvent).scale;
      gestureScale = typeof s === "number" && s > 0 ? s : 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as SafariGestureEvent;
      const next = typeof ge.scale === "number" && ge.scale > 0 ? ge.scale : 1;
      if (gestureScale > 0 && next !== gestureScale) {
        const rect = el.getBoundingClientRect();
        const cx =
          typeof ge.clientX === "number" && Number.isFinite(ge.clientX)
            ? ge.clientX - rect.left
            : undefined;
        const cy =
          typeof ge.clientY === "number" && Number.isFinite(ge.clientY)
            ? ge.clientY - rect.top
            : undefined;
        zoomAt(next / gestureScale, cx, cy);
        gestureScale = next;
      }
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      gestureScale = 1;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("wheel", blockBrowserZoom, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      window.removeEventListener("wheel", blockBrowserZoom);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  }, [zoomAt]);

  // Keyboard shortcuts (Esc dismisses in priority order; V/C switches tools; Cmd/Ctrl +/-/0 zooms)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (composer) {
          setComposer(null);
          return;
        }
        if (editingId) {
          setEditingId(null);
          return;
        }
        if (sandboxModalOpen) {
          setSandboxModalOpen(false);
          return;
        }
        if (sessionFallback) {
          setSessionFallback(null);
          return;
        }
        if (liveCard && tool === "comment") {
          setTool("browse");
          return;
        }
        exitLiveCard();
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          zoomAt(1.25);
          return;
        }
        if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          zoomAt(1 / 1.25);
          return;
        }
        if (e.key === "0") {
          e.preventDefault();
          resetView();
          return;
        }
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        (e.target as HTMLElement | null)?.isContentEditable
      )
        return;
      if (e.key.toLowerCase() === "v") setTool("browse");
      if (e.key.toLowerCase() === "c") setTool("comment");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    composer,
    editingId,
    sandboxModalOpen,
    sessionFallback,
    liveCard,
    tool,
    exitLiveCard,
    zoomAt,
    resetView,
  ]);

  // Requirement #4 & #7: Click mobile -> auto-attach FREE if sandbox already running; else prompt Connect/Billing
  const handleSelectPlatform = useCallback(
    async (t: TargetInfo) => {
      exitLiveCard();
      if (t.engine === "peach" && t.locked) {
        setPendingMobileTarget(t.id);
        showToast("Checking Disposabl sandbox…");
        try {
          const check = await api<{ sandbox: SandboxState }>("/api/sandbox/status?check=1");
          await loadState();
          if (check.sandbox.mobileUnlocked) {
            setTarget(t.id);
            setOrientation(t.orientations[0] || "portrait");
            setPendingMobileTarget(null);
            showToast("Connected to running sandbox — loading mobile screens");
            return;
          }
        } catch {
          /* fall through to modal */
        }
        setSandboxModalOpen(true);
        return;
      }
      setTarget(t.id);
      if (!t.orientations.includes(orientation)) setOrientation(t.orientations[0] || "portrait");
    },
    [orientation, exitLiveCard, loadState, showToast],
  );

  const handleConnectSandbox = useCallback(async () => {
    try {
      const res = await api<{ ok: boolean; sandbox: SandboxState; error?: string }>(
        "/api/sandbox/connect",
        {
          method: "POST",
          body: JSON.stringify({ theme }),
        },
      );
      await loadState();
      if (res.sandbox?.mobileUnlocked) {
        setSandboxModalOpen(false);
        const nextTgt = pendingMobileTarget || "ios";
        setTarget(nextTgt);
        setPendingMobileTarget(null);
        showToast("Mobile sandbox connected — loading all mobile screens");
      }
    } catch (err) {
      await loadState();
      showToast(err instanceof Error ? err.message : "Failed to connect sandbox");
    }
  }, [theme, pendingMobileTarget, loadState, showToast]);

  const handleAutoSignIn = useCallback(async () => {
    setSigningIn(true);
    setSessionFallback(null);
    showToast("Creating Canvas dev user…");
    try {
      const res = await api<{
        ok: boolean;
        session?: { email?: string | null };
      }>("/api/session/login", { method: "POST", body: JSON.stringify({}) });
      lastAutoSyncRef.current = "";
      await loadState();
      setSessionId("signed-in");
      showToast(
        res.session?.email ? `Signed in as ${res.session.email}` : "Signed in as Canvas dev user",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed creating Canvas dev user";
      if (err instanceof ApiError && err.canManualLogin) {
        setSessionFallback({ message: msg, canManualLogin: true });
      } else {
        showToast(msg);
      }
    } finally {
      setSigningIn(false);
    }
  }, [loadState, showToast]);

  const handleManualBrowserSignIn = useCallback(async () => {
    setSigningIn(true);
    setSessionFallback(null);
    showToast("Complete sign-in in the opened browser window…");
    try {
      await api("/api/session/login", {
        method: "POST",
        body: JSON.stringify({ mode: "browser" }),
      });
      lastAutoSyncRef.current = "";
      await loadState();
      setSessionId("signed-in");
      showToast("Signed-in session saved");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Sign-in cancelled");
    } finally {
      setSigningIn(false);
    }
  }, [loadState, showToast]);

  const handleDoubleClickCard = useCallback(
    async (screen: ScreenInfo, frame: VariantFrame) => {
      if (tool === "comment") return;
      await openLiveForScreen(screen, frame);
    },
    [tool, openLiveForScreen],
  );

  const handleAddComment = useCallback(async () => {
    if (!composer || !draftBody.trim()) return;
    try {
      await api("/api/comments", {
        method: "POST",
        body: JSON.stringify({
          screenId: composer.screen.id,
          route: composer.screen.route,
          sourceFile: composer.screen.sourceFile,
          sourceLocation: composer.sourceLocation,
          target,
          theme,
          orientation,
          sessionId: effectiveSessionId,
          xPct: composer.xPct,
          yPct: composer.yPct,
          selector: composer.selector,
          label: composer.label,
          interactionState: composer.liveInteractive
            ? draftInteractionState.trim() || "Live interactive state"
            : null,
          body: draftBody.trim(),
          author: "user",
        }),
      });
      setComposer(null);
      setDraftBody("");
      setDraftInteractionState("");
      await loadState();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed saving comment");
    }
  }, [
    composer,
    draftBody,
    draftInteractionState,
    target,
    theme,
    orientation,
    effectiveSessionId,
    loadState,
    showToast,
  ]);

  const handleCopyPrompt = useCallback(async () => {
    try {
      const { prompt } = await api<{ prompt: string }>("/api/comments/prompt");
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast("Could not copy comments to clipboard");
    }
  }, [showToast]);

  // Full Agent ↔ User browser bridge
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__disposablCanvas = {
      getState: () => loadState(),
      getComments: (openOnly = false) => api(`/api/comments${openOnly ? "?open=1" : ""}`),
      getPrompt: () => api<{ prompt: string }>("/api/comments/prompt").then((r) => r.prompt),
      addComment: (c: Record<string, unknown>) =>
        api("/api/comments", {
          method: "POST",
          body: JSON.stringify({
            author: "agent",
            target,
            theme,
            orientation,
            sessionId: effectiveSessionId,
            ...c,
          }),
        }).then(() => loadState()),
      editComment: (id: string, body: string) =>
        api(`/api/comments/${id}`, { method: "PATCH", body: JSON.stringify({ body }) }).then(() =>
          loadState(),
        ),
      resolveComment: (id: string, note?: string) =>
        api(`/api/comments/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "resolved", resolutionNote: note ?? null }),
        }).then(() => loadState()),
      reopenComment: (id: string) =>
        api(`/api/comments/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "open" }),
        }).then(() => loadState()),
      deleteComment: (id: string) =>
        api(`/api/comments/${id}`, { method: "DELETE" }).then(() => loadState()),
      refresh: (fresh = true) => triggerSync({ fresh }),
      interact: (opts: Record<string, unknown>) =>
        api("/api/interact", {
          method: "POST",
          body: JSON.stringify({
            target,
            theme,
            orientation,
            sessionId: effectiveSessionId,
            ...opts,
          }),
        }),
      focusScreen: (routeOrId: string) => focusScreen(routeOrId),
      openLive: async (routeOrId: string) => {
        const match = (data?.snapshot.screens ?? []).find(
          (s) => s.route === routeOrId || s.id === routeOrId,
        );
        if (!match) return false;
        focusScreen(match.route);
        const key = variantKey(target, theme, orientation, effectiveSessionId);
        return openLiveForScreen(match, match.variants[key] ?? null);
      },
      exitLive: () => exitLiveCard(),
      getNodes: async (routeOrId: string) => {
        const match = (data?.snapshot.screens ?? []).find(
          (s) => s.route === routeOrId || s.id === routeOrId,
        );
        if (!match) return [];
        const key = variantKey(target, theme, orientation, effectiveSessionId);
        const frame = match.variants[key];
        if (!frame?.nodesFile) return [];
        const tok = (window as unknown as { __CANVAS_TOKEN__?: string }).__CANVAS_TOKEN__;
        const res = await fetch(
          `/api/objects/${encodeURIComponent(frame.nodesFile)}`,
          tok ? { headers: { "X-Canvas-Token": tok } } : undefined,
        );
        const nodes = (await res.json().catch(() => [])) as DomNode[];
        const w = frame.contentWidth || frame.viewportWidth || 1;
        const h = frame.contentHeight || frame.viewportHeight || 1;
        return (Array.isArray(nodes) ? nodes : []).map((n) => ({
          ...n,
          xPct: +((n.rect.x + n.rect.w / 2) / w).toFixed(4),
          yPct: +((n.rect.y + n.rect.h / 2) / h).toFixed(4),
        }));
      },
      setView: (v: {
        target?: string;
        theme?: Theme;
        orientation?: string;
        sessionId?: string;
        tool?: "browse" | "comment";
        route?: string;
        live?: boolean;
      }) => {
        if (v.target) setTarget(v.target);
        if (v.theme) setTheme(v.theme);
        if (v.orientation) setOrientation(v.orientation);
        if (v.sessionId) setSessionId(v.sessionId);
        if (v.tool) setTool(v.tool);
        if (v.live === false) exitLiveCard();
        if (v.route) {
          focusScreen(v.route);
          if (v.live === true) {
            const match = (data?.snapshot.screens ?? []).find(
              (s) => s.route === v.route || s.id === v.route,
            );
            if (match) {
              const nextTgt = v.target ?? target;
              const nextOrient = v.orientation ?? orientation;
              const nextTheme = v.theme ?? theme;
              const nextSess = v.sessionId ?? effectiveSessionId;
              const key = variantKey(nextTgt, nextTheme, nextOrient, nextSess);
              void openLiveForScreen(match, match.variants[key] ?? null, {
                target: nextTgt,
                orientation: nextOrient,
              });
            }
          }
        }
      },
    };
  }, [
    loadState,
    triggerSync,
    focusScreen,
    openLiveForScreen,
    exitLiveCard,
    data,
    target,
    theme,
    orientation,
    effectiveSessionId,
  ]);

  const vk = variantKey(target, theme, orientation, effectiveSessionId);
  const openComments = useMemo(
    () => (data?.comments ?? []).filter((c) => c.status !== "resolved"),
    [data],
  );
  const sb = data?.sandbox;
  const isRedSandbox = Boolean(sb && !sb.mobileUnlocked && sb.disconnectedReason);
  const screens = useMemo(() => {
    if (!data) return [];
    return activeTargetInfo?.engine === "peach"
      ? data.snapshot.screens.slice(0, 1)
      : data.snapshot.screens;
  }, [data, activeTargetInfo]);
  const scrollableScreenIds = useMemo(
    () => screens.filter((s) => Boolean(s.variants[vk]?.scrollable)).map((s) => s.id),
    [screens, vk],
  );
  const anyExpanded = scrollableScreenIds.some((id) => Boolean(expandedScreens[id]));
  const toggleExpandAll = useCallback(() => {
    if (anyExpanded) {
      setExpandedScreens({});
    } else {
      const next: Record<string, boolean> = {};
      for (const id of scrollableScreenIds) next[id] = true;
      setExpandedScreens(next);
    }
  }, [anyExpanded, scrollableScreenIds]);
  const signedInSessionInfo = useMemo(
    () => data?.snapshot.sessions.find((s) => s.id === "signed-in") ?? null,
    [data],
  );

  const findHitNode = (
    screen: ScreenInfo,
    frame: VariantFrame,
    px: number,
    py: number,
  ): DomNode | null => {
    const nodes = frame.nodesFile ? nodesCache[frame.nodesFile] || [] : [];
    let best: DomNode | null = null;
    let bestArea = Infinity;
    for (const n of nodes) {
      const r = n.rect;
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
        const area = r.w * r.h;
        if (area < bestArea) {
          best = n;
          bestArea = area;
        }
      }
    }
    return best;
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-background text-foreground select-none">
      {/* Top Floating Islands */}
      <header className="pointer-events-none fixed inset-x-4 top-3 z-40 flex items-center justify-between gap-2">
        {/* Left Island: App Brand + Branch + Sandbox Status */}
        <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-border bg-card/90 px-3 py-1.5 shadow-md backdrop-blur-md">
          <a
            id="app-brand"
            href={data?.devUrl || "#"}
            target="_blank"
            rel="noopener noreferrer"
            data-tip={data?.devUrl ? `Open live app (${data.devUrl})` : "Live app"}
            className="text-sm font-semibold tracking-tight text-foreground no-underline hover:opacity-80"
          >
            {data?.snapshot.appName || "Disposabl Canvas"}
          </a>
          {data?.snapshot.branch && (
            <Badge variant="secondary" className="font-mono text-[11px]">
              {data.snapshot.branch}
            </Badge>
          )}
          {sb && !sb.localSandbox && (
            <button
              type="button"
              onClick={() => setSandboxModalOpen(true)}
              data-tip={
                sb.connected
                  ? "Cloud mobile sandbox connected"
                  : sb.disconnectedReason === "credits"
                    ? "Out of credits — click to top up billing"
                    : sb.disconnectedReason === "stopped"
                      ? "Mobile sandbox stopped — click to reconnect"
                      : sb.sandboxRunning
                        ? "Running sandbox detected — click any mobile platform"
                        : "Connect mobile sandbox"
              }
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                sb.connected
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
                  : isRedSandbox
                    ? "border-destructive/40 bg-destructive/15 text-destructive"
                    : "border-border bg-secondary/70 text-muted-foreground hover:text-foreground",
              )}
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  sb.connected
                    ? "bg-emerald-500"
                    : isRedSandbox
                      ? "bg-destructive"
                      : sb.sandboxRunning
                        ? "bg-amber-400"
                        : "bg-muted-foreground/50",
                )}
              />
              {sb.connected
                ? "Mobile Live"
                : sb.disconnectedReason === "credits"
                  ? "Credits Empty"
                  : isRedSandbox
                    ? "Sandbox Off"
                    : "Mobile"}
            </button>
          )}
        </div>

        {/* Center Island: Platforms, Theme, Orientation, Session */}
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-border bg-card/90 p-1 shadow-md backdrop-blur-md">
          <div className="flex items-center gap-0.5">
            {(data?.snapshot.targets ?? []).map((t) => {
              const active = t.id === target;
              const tip =
                t.engine === "peach" && t.locked
                  ? isRedSandbox
                    ? `${t.label} — Sandbox disconnected, click to reconnect`
                    : `${t.label} — Click to load mobile simulator`
                  : t.label;
              return (
                <Button
                  key={t.id}
                  size="sm"
                  variant={active ? "default" : "ghost"}
                  data-tip={tip}
                  onClick={() => void handleSelectPlatform(t)}
                  className="h-8 gap-1.5 px-2.5 text-xs"
                >
                  <PlatformIcon id={t.id} />
                  {active && <span>{t.shortLabel}</span>}
                  {t.engine === "peach" && t.locked && isRedSandbox && (
                    <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                  )}
                </Button>
              );
            })}
          </div>

          {activeTargetInfo && activeTargetInfo.orientations.length > 1 && (
            <>
              <div className="h-4 w-px bg-border" />
              <div className="flex items-center gap-0.5">
                {activeTargetInfo.orientations.map((o) => (
                  <Button
                    key={o}
                    size="sm"
                    variant={orientation === o ? "secondary" : "ghost"}
                    data-tip={`Orientation: ${o}`}
                    onClick={() => setOrientation(o)}
                    className="h-8 px-2 text-xs capitalize"
                  >
                    {o}
                  </Button>
                ))}
              </div>
            </>
          )}

          <div className="h-4 w-px bg-border" />
          <Button
            size="sm"
            variant="ghost"
            data-tip={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode`}
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            className="h-8 px-2.5 text-xs"
          >
            {theme === "dark" ? "Dark" : "Light"}
          </Button>

          {activeTargetInfo?.engine === "web" && (
            <>
              <div className="h-4 w-px bg-border" />
              <Button
                size="sm"
                disabled={signingIn}
                variant={sessionId === "signed-in" ? "secondary" : "ghost"}
                data-tip={
                  sessionId === "signed-in"
                    ? signedInSessionInfo?.email
                      ? `Viewing Signed in (${signedInSessionInfo.email}) — click for Signed out`
                      : "Viewing Signed in — click for Signed out"
                    : "Switch to Signed in (auto-creates dev Canvas user)"
                }
                onClick={() => {
                  if (sessionId === "signed-in") {
                    setSessionId("signed-out");
                    return;
                  }
                  if (signedInSessionInfo?.hasSession) {
                    setSessionId("signed-in");
                    return;
                  }
                  void handleAutoSignIn();
                }}
                className="h-8 gap-1.5 px-2.5 text-xs"
              >
                {signingIn ? <Spinner size="sm" /> : null}
                {sessionId === "signed-in" ? "Signed in" : "Signed out"}
              </Button>
            </>
          )}

          {scrollableScreenIds.length > 0 && (
            <>
              <div className="h-4 w-px bg-border" />
              <Button
                size="sm"
                variant={anyExpanded ? "secondary" : "ghost"}
                aria-label={anyExpanded ? "Collapse all pages" : "Expand all pages"}
                data-tip={anyExpanded ? "Collapse all pages" : "Expand all pages"}
                onClick={toggleExpandAll}
                className="relative h-8 w-8 p-0 before:absolute before:-inset-2 before:content-['']"
              >
                <ExpandCollapseIcon expanded={anyExpanded} />
              </Button>
            </>
          )}
        </div>

        {/* Right Island: Comments Drawer + Refresh */}
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-border bg-card/90 p-1 shadow-md backdrop-blur-md">
          <Button
            size="sm"
            variant={drawerOpen ? "secondary" : "ghost"}
            onClick={() => setDrawerOpen((o) => !o)}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            Comments
            {openComments.length > 0 && (
              <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                {openComments.length}
              </Badge>
            )}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={Boolean(data?.syncing)}
            data-tip="Refresh current view"
            onClick={() => void triggerSync({ fresh: true })}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            {data?.syncing ? <Spinner size="sm" /> : "↻"} Refresh
          </Button>
        </div>
      </header>

      {/* Infinite Pan/Zoom Dot-Grid Canvas */}
      <main
        ref={mainRef}
        className={cn(
          "canvas-dot-grid h-full w-full touch-none overscroll-none overflow-hidden",
          tool === "comment" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing",
        )}
        onMouseDown={(e) => {
          if (tool !== "browse" || (e.target as HTMLElement).closest("[data-card-interactive]"))
            return;
          dragRef.current = { sx: e.clientX, sy: e.clientY, px: view.x, py: view.y };
        }}
        onMouseMove={(e) => {
          if (!dragRef.current) return;
          const nextX = dragRef.current.px + (e.clientX - dragRef.current.sx);
          const nextY = dragRef.current.py + (e.clientY - dragRef.current.sy);
          setView((v) => ({ ...v, x: nextX, y: nextY }));
        }}
        onMouseUp={() => {
          dragRef.current = null;
        }}
        onMouseLeave={() => {
          dragRef.current = null;
        }}
      >
        <div
          style={{
            transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})`,
            transformOrigin: "0 0",
          }}
          className="inline-flex w-max flex-nowrap items-start gap-12 p-8"
        >
          {screens.map((screen) => {
            const frame = screen.variants[vk];
            const cardComments = (data?.comments ?? []).filter(
              (c) =>
                c.screenId === screen.id &&
                c.target === target &&
                c.theme === theme &&
                c.orientation === orientation &&
                c.sessionId === effectiveSessionId &&
                c.status !== "resolved",
            );
            const isLive = liveCard?.screenId === screen.id;
            const w = frame?.viewportWidth || (target === "web-desktop" ? 1440 : 390);
            const viewportH = frame?.viewportHeight || (target === "web-desktop" ? 900 : 844);
            const fullH = frame?.contentHeight || viewportH;
            const canExpand = Boolean(frame?.scrollable && fullH > viewportH);
            const isExpanded = canExpand && Boolean(expandedScreens[screen.id]);
            const h = isLive && liveCard ? liveCard.height : isExpanded ? fullH : viewportH;
            const hovered = hoverNode?.screenId === screen.id ? hoverNode.node : null;

            return (
              <div
                key={screen.id}
                data-screen-route={screen.route}
                ref={(el) => {
                  screenCardRefs.current[screen.id] = el;
                }}
                className="flex shrink-0 flex-col gap-2"
              >
                <div className="flex min-h-6 items-center justify-between gap-3 px-1 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-foreground">{screen.label}</span>
                    <span className="font-mono text-muted-foreground">{screen.route}</span>
                    {isLive && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                        Live
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {isLive ? (
                      <>
                        <Button
                          size="sm"
                          variant={tool === "browse" ? "default" : "ghost"}
                          data-card-interactive="1"
                          className="relative h-6 min-w-11 px-2 text-[11px] before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
                          onClick={() => setTool("browse")}
                        >
                          Interact
                        </Button>
                        <Button
                          size="sm"
                          variant={tool === "comment" ? "default" : "ghost"}
                          data-card-interactive="1"
                          data-tip="Pin a comment on this live state without closing open dropdowns or modals"
                          className="relative h-6 min-w-11 px-2 text-[11px] before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
                          onClick={() => setTool("comment")}
                        >
                          Comment
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          data-card-interactive="1"
                          className="relative h-6 px-2 text-[11px] before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
                          onClick={exitLiveCard}
                        >
                          Exit live (Esc)
                        </Button>
                      </>
                    ) : (
                      <>
                        {frame && (
                          <span className="text-[11px] text-muted-foreground">
                            Double-click to interact
                          </span>
                        )}
                        {canExpand && (
                          <Button
                            size="sm"
                            variant={isExpanded ? "secondary" : "ghost"}
                            data-card-interactive="1"
                            aria-label={isExpanded ? "Collapse page" : "Expand full page"}
                            data-tip={isExpanded ? "Collapse to viewport" : "Expand full page"}
                            className="relative h-7 w-7 p-0 before:absolute before:-inset-2.5 before:content-['']"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedScreens((prev) => ({
                                ...prev,
                                [screen.id]: !prev[screen.id],
                              }));
                            }}
                          >
                            <ExpandCollapseIcon expanded={isExpanded} size={13} />
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div
                  data-card-interactive={isLive && tool !== "comment" ? "1" : undefined}
                  style={{ width: w, height: h }}
                  className={cn(
                    "relative overflow-hidden border border-border bg-card shadow-2xl",
                    frame?.hasDeviceFrame
                      ? "rounded-[36px] border-0 bg-transparent shadow-none"
                      : "rounded-2xl",
                    isLive && tool === "comment" && "ring-2 ring-primary/60",
                  )}
                  onDoubleClick={() => frame && void handleDoubleClickCard(screen, frame)}
                  onMouseMove={(e) => {
                    if (tool !== "comment" || !frame || isLive) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const px = (e.clientX - rect.left) / zoom;
                    const py = (e.clientY - rect.top) / zoom;
                    const hit = findHitNode(screen, frame, px, py);
                    setHoverNode(hit ? { screenId: screen.id, node: hit } : null);
                  }}
                  onMouseLeave={() => setHoverNode(null)}
                  onClick={(e) => {
                    if (tool !== "comment" || !frame || isLive) return;
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const px = (e.clientX - rect.left) / zoom;
                    const py = (e.clientY - rect.top) / zoom;
                    const xPct = Math.max(0, Math.min(1, px / w));
                    const yPct = Math.max(0, Math.min(1, py / fullH));
                    const hit = findHitNode(screen, frame, px, py);
                    setComposer({
                      screen,
                      xPct,
                      yPct,
                      selector: hit?.selector ?? null,
                      label: hit?.label ?? null,
                      sourceLocation: hit?.source ?? screen.sourceFile ?? null,
                    });
                    setDraftBody("");
                    setDraftInteractionState("");
                  }}
                >
                  {isLive && liveCard ? (
                    <>
                      <iframe
                        src={liveCard.url}
                        style={{ width: liveCard.width, height: liveCard.height }}
                        className={cn(
                          "h-full w-full border-0 bg-background",
                          tool === "comment" && "pointer-events-none",
                        )}
                      />
                      {tool === "comment" && (
                        <div
                          data-card-interactive="1"
                          aria-label={`Comment overlay for live ${screen.label}`}
                          className="absolute inset-0 z-20 cursor-crosshair bg-transparent"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            const rect = e.currentTarget.getBoundingClientRect();
                            const px = (e.clientX - rect.left) / zoom;
                            const py = (e.clientY - rect.top) / zoom;
                            const xPct = Math.max(0, Math.min(1, px / w));
                            const yPct = Math.max(0, Math.min(1, py / fullH));
                            setComposer({
                              screen,
                              xPct,
                              yPct,
                              selector: null,
                              label: null,
                              sourceLocation: screen.sourceFile ?? null,
                              liveInteractive: true,
                            });
                            setDraftBody("");
                            setDraftInteractionState("");
                          }}
                        />
                      )}
                    </>
                  ) : frame ? (
                    <img
                      src={`/api/objects/${encodeURIComponent(frame.frameFile)}`}
                      alt={screen.label}
                      draggable={false}
                      decoding="async"
                      className="block w-full"
                    />
                  ) : (
                    <div className="flex h-full min-h-[360px] flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
                      {data?.syncing ? <Spinner /> : null}
                      <span>
                        {data?.syncing
                          ? `Capturing ${screen.label}…`
                          : "Not captured yet — click Refresh"}
                      </span>
                    </div>
                  )}

                  {/* Collapsed scrollable fold indicator */}
                  {canExpand && !isExpanded && !isLive && tool !== "comment" && (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex h-20 items-end justify-center bg-gradient-to-t from-background/85 via-background/30 to-transparent pb-3">
                      <button
                        type="button"
                        data-card-interactive="1"
                        onDoubleClick={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedScreens((prev) => ({ ...prev, [screen.id]: true }));
                        }}
                        className="pointer-events-auto inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card/95 px-4 py-2 text-xs font-medium text-foreground shadow-md backdrop-blur-md transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <ExpandCollapseIcon expanded={false} size={13} />
                        Expand full page
                      </button>
                    </div>
                  )}

                  {/* DevTools Element Highlight */}
                  {tool === "comment" && hovered && (
                    <div
                      style={{
                        left: hovered.rect.x,
                        top: hovered.rect.y,
                        width: hovered.rect.w,
                        height: hovered.rect.h,
                      }}
                      className="pointer-events-none absolute z-20 rounded border-2 border-primary bg-primary/10"
                    >
                      <div className="absolute -top-6 left-0 whitespace-nowrap rounded bg-primary px-1.5 py-0.5 font-mono text-[10px] text-primary-foreground shadow">
                        {hovered.source || hovered.label || hovered.tag}
                      </div>
                    </div>
                  )}

                  {/* Open Comment Pins */}
                  {(frame || isLive) &&
                    cardComments.map((c, idx) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDrawerOpen(true);
                        }}
                        style={{ left: `${c.xPct * 100}%`, top: `${c.yPct * fullH}px` }}
                        className="absolute z-30 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-background bg-primary text-[11px] font-bold text-primary-foreground shadow-md"
                      >
                        {idx + 1}
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      </main>

      {/* Bottom Floating Dock */}
      <div className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-2xl border border-border bg-card/95 p-1.5 shadow-xl backdrop-blur-md">
        <Button
          size="sm"
          variant={tool === "browse" ? "default" : "ghost"}
          onClick={() => setTool("browse")}
          className="h-8 px-3 text-xs"
        >
          {liveCard ? "Interact" : "Browse"} <span className="ml-1 opacity-60">V</span>
        </Button>
        <Button
          size="sm"
          variant={tool === "comment" ? "default" : "ghost"}
          onClick={() => setTool("comment")}
          className="h-8 px-3 text-xs"
        >
          Comment <span className="ml-1 opacity-60">C</span>
        </Button>
        <div className="mx-1 h-4 w-px bg-border" />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => zoomAt(1 / 1.25)}
          className="h-8 w-8 p-0 text-xs"
        >
          −
        </Button>
        <span className="w-11 text-center font-mono text-xs text-muted-foreground">
          {Math.round(zoom * 100)}%
        </span>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => zoomAt(1.25)}
          className="h-8 w-8 p-0 text-xs"
        >
          +
        </Button>
        <Button size="sm" variant="ghost" onClick={resetView} className="h-8 px-2 text-xs">
          Fit
        </Button>
        {openComments.length > 0 && (
          <>
            <div className="mx-1 h-4 w-px bg-border" />
            <Button
              size="sm"
              variant="default"
              id="dock-copy-btn"
              onClick={() => void handleCopyPrompt()}
              className="h-8 px-3 text-xs"
            >
              {copied
                ? "Copied ✓"
                : `Copy ${openComments.length} Comment${openComments.length === 1 ? "" : "s"}`}
            </Button>
          </>
        )}
      </div>

      {/* Comments Drawer */}
      {drawerOpen && (
        <aside className="fixed top-16 right-4 bottom-20 z-40 flex w-88 flex-col overflow-hidden rounded-2xl border border-border bg-card/95 shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <span className="text-sm font-semibold">Comments ({openComments.length} open)</span>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => setDrawerOpen(false)}
            >
              Close
            </Button>
          </div>
          <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
            {(data?.comments ?? []).length === 0 && (
              <p className="py-8 text-center text-xs text-muted-foreground">
                Press C or click Comment, then click any element on a screen.
              </p>
            )}
            {(data?.comments ?? []).map((c) => (
              <div
                key={c.id}
                className={cn(
                  "rounded-xl border border-border bg-background/70 p-3 text-xs",
                  c.status === "resolved" && "opacity-55",
                )}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 truncate">
                    <span className="font-mono font-medium text-foreground">{c.route}</span>
                    {c.author === "agent" && (
                      <Badge variant="secondary" className="text-[10px]">
                        Agent
                      </Badge>
                    )}
                  </div>
                  <span className="text-[10px] text-muted-foreground">{c.target}</span>
                </div>
                {(c.sourceLocation || c.label || c.interactionState) && (
                  <div className="mb-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                    {c.interactionState && (
                      <Badge variant="secondary" className="px-1.5 py-0 font-sans text-[10px]">
                        {c.interactionState}
                      </Badge>
                    )}
                    {(c.sourceLocation || c.label) && (
                      <span className="truncate">{c.sourceLocation || c.label}</span>
                    )}
                  </div>
                )}
                {editingId === c.id ? (
                  <div className="space-y-2">
                    <Textarea
                      value={editingBody}
                      onValueChange={setEditingBody}
                      rows={2}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setEditingId(null);
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void api(`/api/comments/${c.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ body: editingBody }),
                          }).then(() => {
                            setEditingId(null);
                            void loadState();
                          });
                        }
                      }}
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        onClick={() =>
                          void api(`/api/comments/${c.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ body: editingBody }),
                          }).then(() => {
                            setEditingId(null);
                            void loadState();
                          })
                        }
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p
                    className="m-0 whitespace-pre-wrap text-foreground"
                    onDoubleClick={() => {
                      setEditingId(c.id);
                      setEditingBody(c.body);
                    }}
                  >
                    {c.body}
                  </p>
                )}
                <div className="mt-2 flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      setEditingId(c.id);
                      setEditingBody(c.body);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      void api(`/api/comments/${c.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({
                          status: c.status === "resolved" ? "open" : "resolved",
                        }),
                      }).then(() => loadState())
                    }
                  >
                    {c.status === "resolved" ? "Reopen" : "Resolve"}
                  </button>
                  <button
                    type="button"
                    className="ml-auto cursor-pointer border-0 bg-transparent p-0 text-destructive hover:opacity-80"
                    onClick={() =>
                      void api(`/api/comments/${c.id}`, { method: "DELETE" }).then(() =>
                        loadState(),
                      )
                    }
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        </aside>
      )}

      {/* New Comment Dialog */}
      <Dialog open={Boolean(composer)} onOpenChange={(o) => !o && setComposer(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Comment on {composer?.screen.label}</DialogTitle>
            <DialogDescription>
              {composer?.liveInteractive
                ? `Live interactive state · ${composer?.sourceLocation || composer?.label || composer?.screen.route}`
                : composer?.sourceLocation || composer?.label || composer?.screen.route}
            </DialogDescription>
          </DialogHeader>
          {composer?.liveInteractive && (
            <input
              type="text"
              value={draftInteractionState}
              onChange={(e) => setDraftInteractionState(e.target.value)}
              placeholder="Interaction state (optional, e.g. Dropdown open, Menu closed)"
              className="flex h-9 w-full rounded-lg border border-input bg-card px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
          )}
          <Textarea
            autoFocus
            rows={3}
            value={draftBody}
            onValueChange={setDraftBody}
            placeholder={
              composer?.liveInteractive
                ? "Describe the interactive issue (e.g. clipped when open, focus not returned on close)…"
                : "Describe what should change… (Enter to post, Esc to dismiss)"
            }
            onKeyDown={(e) => {
              if (e.key === "Escape") setComposer(null);
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleAddComment();
              }
            }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setComposer(null)}>
              Cancel
            </Button>
            <Button onClick={() => void handleAddComment()} disabled={!draftBody.trim()}>
              Add Comment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Automatic Dev Sign-in Fallback Dialog (shown only on recoverable auto-provision errors) */}
      <Dialog open={Boolean(sessionFallback)} onOpenChange={(o) => !o && setSessionFallback(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Automatic Canvas Dev Sign-in Unavailable</DialogTitle>
            <DialogDescription>
              Canvas could not auto-create a local dev user yet. Fix the local Convex dev setup and
              retry, or sign in manually in a browser window.
            </DialogDescription>
          </DialogHeader>
          {sessionFallback?.message && (
            <p className="m-0 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {sessionFallback.message}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSessionFallback(null)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              disabled={signingIn}
              onClick={() => void handleAutoSignIn()}
            >
              Retry Auto Sign-in
            </Button>
            {sessionFallback?.canManualLogin && (
              <Button disabled={signingIn} onClick={() => void handleManualBrowserSignIn()}>
                Sign in in browser
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mobile Sandbox Connect / Reconnect / Billing Dialog */}
      <Dialog open={sandboxModalOpen} onOpenChange={setSandboxModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {sb?.disconnectedReason === "credits"
                ? "Out of Disposabl Credits"
                : sb?.disconnectedReason === "stopped"
                  ? "Reconnect Mobile Sandbox"
                  : "Connect Disposabl Mobile Sandbox"}
            </DialogTitle>
            <DialogDescription>
              {sb?.disconnectedReason === "credits"
                ? "Your cloud mobile sandbox paused because credits reached zero. Web & Mobile Web keep running locally for free."
                : sb?.disconnectedReason === "stopped"
                  ? "Your mobile sandbox stopped to avoid idle compute charges. Reconnect to stream iPhone, iPhone Duo, and Android."
                  : "Stream live iPhone, iPhone Duo, and Android simulators using your Disposabl CLI account. Already-running sandboxes connect automatically for free."}
            </DialogDescription>
          </DialogHeader>
          {sb?.error && (
            <p className="m-0 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {sb.error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSandboxModalOpen(false)}>
              Keep Using Web
            </Button>
            {sb?.disconnectedReason === "credits" ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (/^https?:\/\//i.test(sb.billingUrl)) {
                      window.open(sb.billingUrl, "_blank", "noopener,noreferrer");
                    }
                  }}
                >
                  Add Credits ↗
                </Button>
                <Button
                  disabled={Boolean(sb?.connecting)}
                  onClick={() => void handleConnectSandbox()}
                >
                  {sb?.connecting ? "Checking…" : "Recheck & Connect"}
                </Button>
              </>
            ) : sb?.connected ? (
              <Button
                variant="destructive"
                onClick={() =>
                  void api("/api/sandbox/disconnect", { method: "POST" }).then(() => {
                    setSandboxModalOpen(false);
                    void loadState();
                  })
                }
              >
                Disconnect Sandbox
              </Button>
            ) : (
              <Button
                disabled={Boolean(sb?.connecting)}
                onClick={() => void handleConnectSandbox()}
              >
                {sb?.connecting
                  ? "Connecting…"
                  : sb?.signedIn
                    ? "Connect Mobile Sandbox"
                    : "Sign in & Connect"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {(() => {
        const bannerText = data?.syncError || data?.snapshot.warnings?.[0] || null;
        if (!bannerText || bannerText === dismissedError) return null;
        return (
          <div className="fixed bottom-20 left-4 z-40 max-w-md rounded-xl border border-destructive/40 bg-card/95 px-3.5 py-2.5 text-xs text-foreground shadow-lg backdrop-blur-md">
            <div className="mb-1 flex items-center justify-between gap-3">
              <span className="font-semibold text-destructive">
                {data?.syncError
                  ? "Canvas capture issue"
                  : `${data?.snapshot.warnings.length} capture warning${data?.snapshot.warnings.length === 1 ? "" : "s"}`}
              </span>
              <button
                type="button"
                aria-label="Dismiss capture notice"
                onClick={() => setDismissedError(bannerText)}
                className="cursor-pointer border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
              >
                ✕
              </button>
            </div>
            <p className="m-0 line-clamp-4 whitespace-pre-wrap text-muted-foreground">
              {bannerText}
            </p>
          </div>
        );
      })()}

      {toast && (
        <div className="fixed top-16 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<CanvasApp />);
