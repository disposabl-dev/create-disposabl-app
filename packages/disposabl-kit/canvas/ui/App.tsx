import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Spinner,
  Textarea,
} from "../../client/ui";

type Theme = "light" | "dark";
type SessionId = "signed-out" | "signed-in";
type BoardLayoutMode = "stacked" | "grouped";
type BoardConfig = {
  layout: BoardLayoutMode;
  sessions: SessionId[];
  themes: Theme[];
  showSavedStates: boolean;
  collapsedGroups: string[];
};
type SavedScreenState = {
  id: string;
  name: string;
  group?: string | null;
  screenId: string;
  route: string;
  target: string;
  theme: Theme;
  orientation: string;
  sessionId: SessionId;
  frameFile: string;
  nodesFile: string | null;
  viewportWidth: number;
  viewportHeight: number;
  contentWidth: number;
  contentHeight: number;
  scrollable: boolean;
  createdAt: string;
  updatedAt: string;
};
type ActiveBoardState = {
  key: string;
  theme: Theme;
  sessionId: SessionId;
  label: string;
};
type TargetInfo = {
  id: string;
  label: string;
  shortLabel: string;
  engine: "web" | "peach" | "macos";
  interactive?: boolean;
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
  pixelWidth?: number;
  pixelHeight?: number;
  devicePtW?: number;
  devicePtH?: number;
  scrollable: boolean;
  hasDeviceFrame?: boolean;
  runtimeError?: string | null;
};
type ScreenInfo = {
  id: string;
  label: string;
  route: string;
  sourceFile: string | null;
  web?: boolean;
  native?: boolean;
  macos?: boolean;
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
  savedStateId?: string | null;
  body: string;
  author: "user" | "agent";
  status: "open" | "resolved";
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
};
type SandboxState = {
  localSandbox: boolean;
  localMode?: "canvas-service" | "peach-daemon" | null;
  signedIn: boolean;
  connected: boolean;
  connecting: boolean;
  sandboxRunning: boolean;
  mobileUnlocked: boolean;
  disconnectedReason: "stopped" | "credits" | null;
  error: string | null;
  loggingIn?: boolean;
  loginUrl?: string | null;
  loginCode?: string | null;
  loginExpiresAt?: number | null;
  loginError?: string | null;
  browserUrl?: string | null;
  billingUrl: string;
  origin?: string;
  credits?: number | null;
  hasCredits?: boolean | null;
  plan?: string | null;
  balanceChecked?: boolean;
  balanceError?: string | null;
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
  syncingTargets?: string[];
  syncError: string | null;
  crossOriginIsolatedBoard?: boolean;
  boardConfig?: Partial<BoardConfig>;
  savedStates?: SavedScreenState[];
  targetErrors?: Record<string, string>;
};

type ApiError = Error & {
  status?: number;
  code?: string;
  data?: Record<string, unknown>;
};

type PendingLiveRequest = {
  screen: ScreenInfo;
  frame: VariantFrame | null;
  target: string;
  orientation: string;
  theme: Theme;
  sessionId: string;
};

const SUPPORTS_CREDENTIALLESS_IFRAME =
  typeof HTMLIFrameElement !== "undefined" && "credentialless" in HTMLIFrameElement.prototype;

const CANONICAL_SESSIONS: SessionId[] = ["signed-out", "signed-in"];
const CANONICAL_THEMES: Theme[] = ["light", "dark"];

function normalizeSessions(raw?: unknown, fallback: SessionId[] = ["signed-out"]): SessionId[] {
  if (!Array.isArray(raw)) return fallback;
  const set = new Set<SessionId>();
  for (const item of raw) {
    if (item === "signed-out" || item === "signed-in") set.add(item);
  }
  const ordered = CANONICAL_SESSIONS.filter((s) => set.has(s));
  return ordered.length > 0 ? ordered : fallback;
}

function normalizeThemes(raw?: unknown, fallback: Theme[] = ["light"]): Theme[] {
  if (!Array.isArray(raw)) return fallback;
  const set = new Set<Theme>();
  for (const item of raw) {
    if (item === "light" || item === "dark") set.add(item);
  }
  const ordered = CANONICAL_THEMES.filter((t) => set.has(t));
  return ordered.length > 0 ? ordered : fallback;
}

function normalizeCollapsedGroups(raw?: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0))].sort();
}

function boardConfigSignature(cfg: BoardConfig): string {
  return JSON.stringify({
    layout: cfg.layout,
    sessions: cfg.sessions,
    themes: cfg.themes,
    showSavedStates: cfg.showSavedStates,
    collapsedGroups: [...cfg.collapsedGroups].sort(),
  });
}

function stateCardKey(targetId: string, screenId: string, theme: Theme, sessionId: string) {
  return `${targetId}:${screenId}:${theme}:${sessionId}`;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const isLoopbackUrl = (raw?: string | null): boolean => {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      LOOPBACK_HOSTS.has(u.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
};
const appendCanvasLiveHash = (baseUrl: string, route: string): string => {
  const full = `${baseUrl.replace(/\/+$/, "")}${route}`;
  if (!isLoopbackUrl(full)) return full;
  return full.includes("#") ? `${full}&__canvas_live` : `${full}#__canvas_live`;
};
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
    throw new Error(
      reloading
        ? "Canvas session refreshed — reconnecting…"
        : "Canvas session expired — reload this tab to reconnect.",
    );
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`) as ApiError;
    err.status = res.status;
    if (typeof data.code === "string") err.code = data.code;
    err.data = data;
    throw err;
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
  if (id === "all")
    return (
      <svg {...p}>
        <rect x="2.5" y="3" width="6.2" height="6.2" rx="1.4" />
        <rect x="11.3" y="3" width="6.2" height="6.2" rx="1.4" />
        <rect x="2.5" y="10.8" width="6.2" height="6.2" rx="1.4" />
        <rect x="11.3" y="10.8" width="6.2" height="6.2" rx="1.4" />
      </svg>
    );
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
        <rect x="5" y="2.5" width="10" height="15" rx="2" />
        <path d="M5.5 6h9" />
        <circle cx="10" cy="11.2" r="2.1" />
        <path d="M8.1 11.2h3.8" />
      </svg>
    );
  if (id === "macos")
    return (
      <svg {...p}>
        <rect x="2.2" y="3.2" width="15.6" height="13.6" rx="2.4" />
        <path d="M2.6 7h14.8" />
        <circle cx="5.1" cy="5.1" r="0.65" fill="currentColor" stroke="none" />
        <circle cx="7.4" cy="5.1" r="0.65" fill="currentColor" stroke="none" />
        <circle cx="9.7" cy="5.1" r="0.65" fill="currentColor" stroke="none" />
      </svg>
    );
  if (id === "ios")
    return (
      <svg {...p}>
        <rect x="5" y="2" width="10" height="16" rx="2.6" />
        <path d="M8.2 4.3h3.6" strokeWidth={2} />
        <path d="M8.4 15.8h3.2" />
      </svg>
    );
  if (id === "ios-duo")
    return (
      <svg {...p}>
        <rect x="2.2" y="3" width="7.2" height="14" rx="1.7" />
        <rect x="10.6" y="3" width="7.2" height="14" rx="1.7" />
        <path d="M10 4.5v11" strokeWidth={1.2} />
      </svg>
    );
  return (
    <svg {...p}>
      <path d="M6.6 5.4 5.1 3.3M13.4 5.4l1.5-2.1" />
      <path d="M4.2 12.2a5.8 5.8 0 0 1 11.6 0v2.3a1.5 1.5 0 0 1-1.5 1.5H5.7a1.5 1.5 0 0 1-1.5-1.5v-2.3Z" />
      <circle cx="7.8" cy="10.4" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="12.2" cy="10.4" r="0.85" fill="currentColor" stroke="none" />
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

function ThemeIcon({ theme }: { theme: Theme }) {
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
  return theme === "dark" ? (
    <svg {...p}>
      <path d="M15.8 11.7A6.5 6.5 0 0 1 8.3 4.2a6.5 6.5 0 1 0 7.5 7.5Z" />
    </svg>
  ) : (
    <svg {...p}>
      <circle cx="10" cy="10" r="3.4" />
      <path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M15.3 4.7 14 6M6 14l-1.3 1.3" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v6A2.5 2.5 0 0 1 13.5 14H8.6L5 17v-3h-.5A2.5 2.5 0 0 1 4 11.5v-6Z" />
    </svg>
  );
}

function CopyIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="7" y="7" width="9.5" height="9.5" rx="2" />
      <path d="M13 7V5.5A2 2 0 0 0 11 3.5H5.5A2 2 0 0 0 3.5 5.5V11A2 2 0 0 0 5.5 13H7" />
    </svg>
  );
}

function SearchIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="9" r="5.5" />
      <path d="m13.2 13.2 3.3 3.3" />
    </svg>
  );
}

function StackLayoutIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="3.2" width="14" height="5.2" rx="1.4" />
      <rect x="3" y="11.6" width="14" height="5.2" rx="1.4" />
    </svg>
  );
}

function GroupLayoutIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="2.8" width="15" height="14.4" rx="2.2" />
      <path d="M2.8 7h14.4" />
      <rect x="5.2" y="9.5" width="3.8" height="5.2" rx="0.9" />
      <rect x="11" y="9.5" width="3.8" height="5.2" rx="0.9" />
    </svg>
  );
}

function StateCheckDot({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-muted-foreground/45 bg-transparent",
      )}
    >
      {active ? (
        <svg
          width={9}
          height={9}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2.5 6.3 5 8.8 9.5 3.6" />
        </svg>
      ) : null}
    </span>
  );
}

function BookmarkIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.2 3.5h9.6a1.2 1.2 0 0 1 1.2 1.2v12.1l-6-3.4-6 3.4V4.7a1.2 1.2 0 0 1 1.2-1.2Z" />
    </svg>
  );
}

function ChevronRightIcon({ size = 14, rotated = false }: { size?: number; rotated?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn(
        "shrink-0 transition-transform duration-150 motion-reduce:transition-none",
        rotated && "rotate-90",
      )}
    >
      <path d="m7.5 4.8 5.2 5.2-5.2 5.2" />
    </svg>
  );
}

function PencilIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.8 3.6a1.8 1.8 0 0 1 2.6 2.6L7.3 15.3l-3.6 1 1-3.6 9.1-9.1Z" />
    </svg>
  );
}

function TrashIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.8 5.8h12.4M8 3.5h4M6 5.8l.7 10a1.4 1.4 0 0 0 1.4 1.3h3.8a1.4 1.4 0 0 0 1.4-1.3l.7-10" />
    </svg>
  );
}

function AlertCircleIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 6.5v4.3" />
      <circle cx="10" cy="13.6" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

function CheckCircleIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="7.5" />
      <path d="m6.8 10.2 2.2 2.2 4.3-4.6" />
    </svg>
  );
}

function DeviceLoginApprovalCard({
  loginUrl,
  loginCode,
  copied,
  onCopy,
}: {
  loginUrl: string;
  loginCode?: string | null;
  copied: boolean;
  onCopy: (url: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-secondary/40 p-4">
      {loginCode && (
        <div className="flex flex-col items-center gap-1 rounded-lg border border-border bg-background px-4 py-3 text-center">
          <span className="text-[11px] font-medium text-muted-foreground">Confirmation code</span>
          <span
            data-testid="disposabl-login-code"
            className="font-mono text-2xl font-semibold tracking-[0.2em] text-foreground tabular-nums select-all"
          >
            {loginCode}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={loginUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground no-underline transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <span>Open approval link ↗</span>
        </a>
        <Button
          size="sm"
          variant="outline"
          onClick={() => onCopy(loginUrl)}
          className="h-9 shrink-0 gap-1.5 px-3 text-xs"
        >
          <CopyIcon size={13} />
          <span>{copied ? "Copied" : "Copy link"}</span>
        </Button>
      </div>
      <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
        <Spinner size="sm" className="h-3.5 w-3.5 shrink-0" />
        <span>Waiting for browser approval…</span>
      </div>
    </div>
  );
}

function defaultOrientationFor(targetId: string, orientations?: string[]) {
  if (orientations && orientations.length > 0) return orientations[0];
  if (targetId === "web-desktop" || targetId === "macos") return "landscape";
  if (targetId === "ios-duo") return "closed";
  return "portrait";
}

const BOARD_CARD_GAP = 40;
const BOARD_SECTION_GAP = 64;
const BOARD_ROW_GAP = 40;
const MIN_BOARD_ZOOM = 0.08;

function sectionCardMetrics(
  targetInfo: TargetInfo,
  orientation: string,
  screenCount: number,
  stateCount = 1,
  layoutMode: BoardLayoutMode = "stacked",
  hasCachedFrames = false,
) {
  const showLockedPlaceholder =
    targetInfo.engine === "peach" && targetInfo.locked && !hasCachedFrames;
  if (showLockedPlaceholder) {
    return { firstCardW: 390, worldW: 390, cardH: 220 };
  }
  const dims = defaultCardDimensions(targetInfo.id, orientation);
  const count = Math.max(1, screenCount);
  const states = Math.max(1, stateCount);
  const groupPadX = layoutMode === "grouped" ? 44 : 0;
  const perStateH =
    layoutMode === "grouped" ? dims.h + 108 : states > 1 ? dims.h + 44 : dims.h + 32;
  const totalCardH =
    states * perStateH +
    Math.max(0, states - 1) * 24 +
    (layoutMode === "stacked" && states > 1 ? 32 : 0);
  return {
    firstCardW: dims.w + groupPadX,
    worldW: count * dims.w + (count - 1) * BOARD_CARD_GAP + groupPadX,
    cardH: totalCardH,
  };
}

function computeMaxBandVisibleW(vw: number, vh: number, topInset: number) {
  const availW = Math.max(240, vw - 80);
  const availH = Math.max(240, vh - topInset - 92);
  const estZoom = Math.max(MIN_BOARD_ZOOM, Math.min(0.82, availH / 3400));
  return Math.max(1600, (availW / estZoom) * 0.9);
}

function groupBoardRows<
  T extends {
    targetInfo: TargetInfo;
    orientation: string;
    screens: ScreenInfo[];
    hasCachedFrames?: boolean;
  },
>(sections: T[], opts: { groupAll: boolean; isCompact: boolean; maxBandVisibleW: number }): T[][] {
  if (!opts.groupAll || opts.isCompact) {
    return sections.map((sec) => [sec]);
  }
  const rows: T[][] = [];
  let mobileRow: T[] = [];
  let mobileRowWidth = 0;
  const flushMobile = () => {
    if (mobileRow.length > 0) {
      rows.push(mobileRow);
      mobileRow = [];
      mobileRowWidth = 0;
    }
  };
  for (const sec of sections) {
    if (sec.targetInfo.engine === "peach") {
      const { firstCardW, worldW } = sectionCardMetrics(
        sec.targetInfo,
        sec.orientation,
        sec.screens.length,
        1,
        "stacked",
        Boolean(sec.hasCachedFrames),
      );
      if (
        mobileRow.length > 0 &&
        mobileRowWidth + BOARD_SECTION_GAP + firstCardW > opts.maxBandVisibleW
      ) {
        flushMobile();
      }
      if (mobileRow.length > 0) {
        mobileRowWidth += BOARD_SECTION_GAP + worldW;
      } else {
        mobileRowWidth = worldW;
      }
      mobileRow.push(sec);
    } else {
      flushMobile();
      rows.push([sec]);
    }
  }
  flushMobile();
  return rows;
}

function screensForTarget(allScreens: ScreenInfo[], targetInfo: TargetInfo): ScreenInfo[] {
  const list =
    targetInfo.engine === "macos"
      ? allScreens.filter((s) => s.macos !== false)
      : targetInfo.engine === "peach"
        ? allScreens.filter((s) => s.native !== false)
        : allScreens.filter((s) => s.web !== false);
  return list.length > 0 ? list : allScreens.slice(0, 1);
}

function defaultCardDimensions(targetId: string, orientation: string) {
  if (targetId === "web-desktop") return { w: 1440, h: 900 };
  if (targetId === "macos") return { w: 1280, h: 840 };
  if (targetId === "ios-duo") {
    return orientation === "closed" ? { w: 420, h: 611 } : { w: 860, h: 605 };
  }
  if (orientation === "landscape") return { w: 844, h: 390 };
  if (targetId === "android") return { w: 390, h: 875 };
  if (targetId === "web-mobile") return { w: 390, h: 844 };
  return { w: 402, h: 874 };
}

function targetSupportsLive(targetInfo?: TargetInfo | null): boolean {
  return Boolean(targetInfo && targetInfo.engine !== "macos" && targetInfo.interactive !== false);
}

function CanvasApp() {
  const [data, setData] = useState<ApiState | null>(null);
  const [target, setTarget] = useState("all");
  const [initialTheme] = useState<Theme>(() => {
    const bootTheme = (window as unknown as { __CANVAS_INITIAL_THEME__?: string })
      .__CANVAS_INITIAL_THEME__;
    if (bootTheme === "light" || bootTheme === "dark") return bootTheme;
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  });
  const [activeThemes, setActiveThemes] = useState<Theme[]>(() => [initialTheme]);
  const [preferredUiTheme, setPreferredUiTheme] = useState<Theme>(() => initialTheme);
  const [activeSessions, setActiveSessions] = useState<SessionId[]>(["signed-out"]);
  const [boardLayoutMode, setBoardLayoutMode] = useState<BoardLayoutMode>("stacked");
  const [showSavedStates, setShowSavedStates] = useState(true);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const theme: Theme =
    activeThemes.length === 1
      ? activeThemes[0]!
      : activeThemes.includes(preferredUiTheme)
        ? preferredUiTheme
        : activeThemes[0] || initialTheme;
  const sessionId: SessionId =
    activeSessions.length === 1
      ? activeSessions[0]!
      : activeSessions.includes("signed-in")
        ? "signed-in"
        : "signed-out";
  const [orientationsByTarget, setOrientationsByTarget] = useState<Record<string, string>>({
    "web-desktop": "landscape",
    "web-mobile": "portrait",
    macos: "landscape",
    ios: "portrait",
    "ios-duo": "closed",
    android: "portrait",
  });
  const [tool, setTool] = useState<"browse" | "comment">("browse");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpQuery, setJumpQuery] = useState("");
  const [jumpIndex, setJumpIndex] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sandboxModalOpen, setSandboxModalOpen] = useState(false);
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [startingLogin, setStartingLogin] = useState(false);
  const [cancellingLogin, setCancellingLogin] = useState(false);
  const [copiedLoginLink, setCopiedLoginLink] = useState(false);
  const [localLoginError, setLocalLoginError] = useState<string | null>(null);
  const [connectingSandbox, setConnectingSandbox] = useState(false);
  const [pendingMobileTarget, setPendingMobileTarget] = useState<string | null>(null);
  const [refreshingBalance, setRefreshingBalance] = useState(false);
  const [appIconFailed, setAppIconFailed] = useState(false);
  const [saveStateOpen, setSaveStateOpen] = useState(false);
  const [saveStateName, setSaveStateName] = useState("");
  const [saveStateGroup, setSaveStateGroup] = useState("");
  const [savingState, setSavingState] = useState(false);
  const [editSavedState, setEditSavedState] = useState<SavedScreenState | null>(null);
  const [editSavedName, setEditSavedName] = useState("");
  const [editSavedGroup, setEditSavedGroup] = useState("");
  const [updatingSavedState, setUpdatingSavedState] = useState(false);
  const [liveCard, setLiveCard] = useState<{
    sessionId: number;
    authSessionId?: string;
    screenKey: string;
    cardKey: string;
    screenId: string;
    route: string;
    target: string;
    theme: Theme;
    orientation: string;
    kind: "iframe" | "mobile-remote";
    liveKind?: string;
    url: string | null;
    streamUrl?: string | null;
    streamActive?: boolean;
    streamFailed?: boolean;
    width: number;
    height: number;
    devicePtW?: number;
    devicePtH?: number;
    overrideFrameFile?: string | null;
    overrideRuntimeError?: string | null;
  } | null>(null);
  const liveSessionSeqRef = useRef(0);
  const liveIframeRef = useRef<HTMLIFrameElement | null>(null);
  const liveBridgeRef = useRef<{ sessionId: number; origin: string } | null>(null);
  const pendingLiveRequestRef = useRef<PendingLiveRequest | null>(null);
  const connectingLiveRef = useRef(false);
  const cardClickRef = useRef<{ cardKey: string; x: number; y: number; pointerId: number } | null>(
    null,
  );
  const [mobileInputText, setMobileInputText] = useState("");
  const [mobileBusy, setMobileBusy] = useState(false);
  const [tapRipple, setTapRipple] = useState<{ x: number; y: number; key: number } | null>(null);
  const mobilePointerRef = useRef<{ x: number; y: number; ptX: number; ptY: number } | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const loadStateInFlightRef = useRef(false);
  const loadStateQueuedRef = useRef(false);
  const desktopHeaderRef = useRef<HTMLElement | null>(null);
  const compactHeaderRef = useRef<HTMLElement | null>(null);
  const headerHeightRef = useRef<number>(89);
  const headerBottomRef = useRef<number>(101);
  const [composer, setComposer] = useState<{
    screen: ScreenInfo;
    target: string;
    theme: Theme;
    orientation: string;
    sessionId: string;
    xPct: number;
    yPct: number;
    selector: string | null;
    label: string | null;
    sourceLocation: string | null;
    liveInteractive?: boolean;
    savedStateId?: string | null;
    savedStateName?: string | null;
  } | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [draftInteractionState, setDraftInteractionState] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [hoverNode, setHoverNode] = useState<{ cardKey: string; node: DomNode } | null>(null);
  const [nodesCache, setNodesCache] = useState<Record<string, DomNode[]>>({});
  const [expandedScreens, setExpandedScreens] = useState<Record<string, boolean>>({});
  const [view, setView] = useState({ zoom: 0.72, x: 48, y: 104 });
  const zoom = view.zoom;
  const [viewportSize, setViewportSize] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1440,
    h: typeof window !== "undefined" ? window.innerHeight : 900,
  }));
  const mainRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const hasAutoFitRef = useRef(false);
  const userAdjustedViewRef = useRef(false);
  const prevLayoutSigRef = useRef<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedCommentId, setCopiedCommentId] = useState<string | null>(null);
  const pendingFocusRef = useRef<{
    route: string;
    screenId: string;
    target: string;
    orientation?: string;
    cardKey?: string;
  } | null>(null);
  const jumpListItemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const dragRef = useRef<{
    sx: number;
    sy: number;
    px: number;
    py: number;
    pointerId: number;
    captured: boolean;
  } | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    dist: number;
    cx: number;
    cy: number;
    zoom: number;
    x: number;
    y: number;
  } | null>(null);
  const screenCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastFramesRef = useRef<Record<string, VariantFrame>>({});
  const lastViewSeqRef = useRef(0);
  const boardConfigRef = useRef<BoardConfig>({
    layout: boardLayoutMode,
    sessions: activeSessions,
    themes: activeThemes,
    showSavedStates,
    collapsedGroups,
  });
  boardConfigRef.current = {
    layout: boardLayoutMode,
    sessions: activeSessions,
    themes: activeThemes,
    showSavedStates,
    collapsedGroups,
  };
  const hydratedBoardConfigRef = useRef(false);
  const lastBoardConfigSigRef = useRef<string | null>(null);
  const boardConfigPendingRef = useRef(0);
  const boardConfigEpochRef = useRef(0);

  const closeSandboxModal = useCallback(() => {
    pendingLiveRequestRef.current = null;
    setSandboxModalOpen(false);
  }, []);

  const closeLoginModal = useCallback(() => {
    setLoginModalOpen(false);
    setLocalLoginError(null);
    setCopiedLoginLink(false);
  }, []);

  const applyAndPersistBoardConfig = useCallback((patch: Partial<BoardConfig>) => {
    const prev = boardConfigRef.current;
    const next: BoardConfig = {
      layout: patch.layout === "grouped" || patch.layout === "stacked" ? patch.layout : prev.layout,
      sessions: patch.sessions ? normalizeSessions(patch.sessions, prev.sessions) : prev.sessions,
      themes: patch.themes ? normalizeThemes(patch.themes, prev.themes) : prev.themes,
      showSavedStates:
        typeof patch.showSavedStates === "boolean" ? patch.showSavedStates : prev.showSavedStates,
      collapsedGroups: patch.collapsedGroups
        ? normalizeCollapsedGroups(patch.collapsedGroups)
        : prev.collapsedGroups,
    };
    boardConfigRef.current = next;
    lastBoardConfigSigRef.current = boardConfigSignature(next);
    const myEpoch = ++boardConfigEpochRef.current;
    setBoardLayoutMode(next.layout);
    setActiveSessions(next.sessions);
    setActiveThemes(next.themes);
    if (next.themes.length === 1) {
      setPreferredUiTheme(next.themes[0]!);
    }
    setShowSavedStates(next.showSavedStates);
    setCollapsedGroups(next.collapsedGroups);
    boardConfigPendingRef.current += 1;
    void api<{ ok?: boolean; boardConfig?: Partial<BoardConfig> }>("/api/board-config", {
      method: "PATCH",
      body: JSON.stringify(patch),
    })
      .then((res) => {
        if (
          res?.boardConfig &&
          boardConfigPendingRef.current === 1 &&
          boardConfigEpochRef.current === myEpoch
        ) {
          const merged: BoardConfig = {
            layout:
              res.boardConfig.layout === "grouped" || res.boardConfig.layout === "stacked"
                ? res.boardConfig.layout
                : next.layout,
            sessions: normalizeSessions(res.boardConfig.sessions, next.sessions),
            themes: normalizeThemes(res.boardConfig.themes, next.themes),
            showSavedStates:
              typeof res.boardConfig.showSavedStates === "boolean"
                ? res.boardConfig.showSavedStates
                : next.showSavedStates,
            collapsedGroups: normalizeCollapsedGroups(res.boardConfig.collapsedGroups),
          };
          lastBoardConfigSigRef.current = boardConfigSignature(merged);
        }
      })
      .catch(() => {
        /* graceful fallback if backend does not support /api/board-config */
      })
      .finally(() => {
        boardConfigPendingRef.current = Math.max(0, boardConfigPendingRef.current - 1);
      });
  }, []);

  const collapsedGroupsSet = useMemo(() => new Set(collapsedGroups), [collapsedGroups]);

  const toggleGroupCollapsed = useCallback(
    (groupKey: string) => {
      const current = new Set(boardConfigRef.current.collapsedGroups);
      if (current.has(groupKey)) current.delete(groupKey);
      else current.add(groupKey);
      applyAndPersistBoardConfig({ collapsedGroups: [...current] });
    },
    [applyAndPersistBoardConfig],
  );

  const activeStates = useMemo<ActiveBoardState[]>(() => {
    const out: ActiveBoardState[] = [];
    for (const th of activeThemes) {
      for (const sid of activeSessions) {
        const sessLabel = sid === "signed-in" ? "Signed in" : "Signed out";
        const themeLabel = th === "dark" ? "Dark" : "Light";
        out.push({
          key: `${th}:${sid}`,
          theme: th,
          sessionId: sid,
          label: activeThemes.length > 1 ? `${themeLabel} · ${sessLabel}` : sessLabel,
        });
      }
    }
    return out;
  }, [activeThemes, activeSessions]);

  const savedStates = useMemo(() => data?.savedStates ?? [], [data?.savedStates]);
  const visibleSavedStates = useMemo(
    () => (showSavedStates ? savedStates : []),
    [showSavedStates, savedStates],
  );
  const existingSavedGroups = useMemo(() => {
    const set = new Set<string>();
    for (const st of savedStates) {
      const g = st.group?.trim();
      if (g) set.add(g);
    }
    return [...set].sort();
  }, [savedStates]);
  const getOrientation = useCallback(
    (targetId: string, orientations?: string[]) => {
      const saved = orientationsByTarget[targetId];
      if (saved && (!orientations || orientations.includes(saved))) return saved;
      return defaultOrientationFor(targetId, orientations);
    },
    [orientationsByTarget],
  );
  const setTargetOrientation = useCallback((targetId: string, orient: string) => {
    setOrientationsByTarget((prev) =>
      prev[targetId] === orient ? prev : { ...prev, [targetId]: orient },
    );
  }, []);
  const orientation = getOrientation(target);
  const viewDefaultsRef = useRef({ target, orientation, theme, sessionId });
  viewDefaultsRef.current = { target, orientation, theme, sessionId };
  const pendingViewRef = useRef<{
    route: string;
    live: boolean | null;
    target: string;
    orientation: string | null;
    theme: Theme;
    sessionId: string;
  } | null>(null);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    userAdjustedViewRef.current = true;
    const el = mainRef.current;
    const fx = cx ?? (el ? el.clientWidth / 2 : window.innerWidth / 2);
    const fy = cy ?? (el ? el.clientHeight / 2 : window.innerHeight / 2);
    setView((v) => {
      const nextZoom = Math.max(MIN_BOARD_ZOOM, Math.min(2.5, v.zoom * factor));
      if (nextZoom === v.zoom) return v;
      const ratio = nextZoom / v.zoom;
      return {
        zoom: nextZoom,
        x: fx - (fx - v.x) * ratio,
        y: fy - (fy - v.y) * ratio,
      };
    });
  }, []);

  const orderedAllTargets = useMemo(() => {
    const list = data?.snapshot.targets ?? [];
    const rank = (id: string) =>
      id === "web-desktop"
        ? 0
        : id === "macos"
          ? 1
          : id === "ios"
            ? 2
            : id === "android"
              ? 3
              : id === "ios-duo"
                ? 4
                : id === "web-mobile"
                  ? 5
                  : 6;
    return [...list].sort((a, b) => rank(a.id) - rank(b.id));
  }, [data]);

  const activeTargetInfo = useMemo(() => {
    if (target === "all") return null;
    return data?.snapshot.targets.find((t) => t.id === target) ?? data?.snapshot.targets[0] ?? null;
  }, [data, target]);

  const signedInSessionInfo = useMemo(
    () => data?.snapshot.sessions.find((s) => s.id === "signed-in") ?? null,
    [data],
  );

  const isCoepIsolated = typeof window !== "undefined" && Boolean(window.crossOriginIsolated);

  const sectionHasCachedFrames = useCallback(
    (targetId: string, orient: string, screens: ScreenInfo[]) => {
      if (
        screens.some((s) =>
          activeStates.some((st) =>
            Boolean(s.variants[variantKey(targetId, st.theme, orient, st.sessionId)]),
          ),
        )
      ) {
        return true;
      }
      return visibleSavedStates.some((st) => st.target === targetId && st.orientation === orient);
    },
    [activeStates, visibleSavedStates],
  );

  const boardSections = useMemo(() => {
    if (!data) return [];
    const targets =
      target === "all" ? orderedAllTargets : activeTargetInfo ? [activeTargetInfo] : [];
    return targets.map((t) => {
      const orient = getOrientation(t.id, t.orientations);
      const sid = sessionId;
      const vk = variantKey(t.id, theme, orient, sid);
      const screens = screensForTarget(data.snapshot.screens, t);
      return {
        targetInfo: t,
        orientation: orient,
        sessionId: sid,
        vk,
        screens,
        hasCachedFrames: sectionHasCachedFrames(t.id, orient, screens),
      };
    });
  }, [
    data,
    target,
    orderedAllTargets,
    activeTargetInfo,
    getOrientation,
    sessionId,
    theme,
    sectionHasCachedFrames,
  ]);

  const getHeaderTopInset = useCallback((vw: number) => {
    if (headerBottomRef.current > 0) {
      return headerBottomRef.current;
    }
    return vw < 1024 ? 62 : 101;
  }, []);

  // Group native mobile targets side-by-side on desktop "All" view only while each
  // platform's first card stays visible horizontally; wrap onto separate rows on
  // compact viewports (< 1024px) or when an app has many native routes.
  const boardRows = useMemo(() => {
    const isCompact = viewportSize.w < 1024;
    const maxBandVisibleW = computeMaxBandVisibleW(
      viewportSize.w,
      viewportSize.h,
      getHeaderTopInset(viewportSize.w),
    );
    return groupBoardRows(boardSections, {
      groupAll: target === "all",
      isCompact,
      maxBandVisibleW,
    });
  }, [target, boardSections, viewportSize.w, viewportSize.h, getHeaderTopInset]);

  const boardRowsKey = useMemo(
    () => boardRows.map((row) => row.map((s) => s.targetInfo.id).join("+")).join("|"),
    [boardRows],
  );

  // Derive flat layout metadata from boardRows so every <section> keeps a stable parent
  // and React key across row-wrapping/compact resizes (preserving live iframe/stream previews).
  const boardLayout = useMemo(() => {
    const rowStartIds = new Set<string>();
    const rowIndexByTarget = new Map<string, number>();
    const groupPadX = boardLayoutMode === "grouped" ? 44 : 0;
    let maxRowW = 0;
    for (let rowIdx = 0; rowIdx < boardRows.length; rowIdx += 1) {
      const row = boardRows[rowIdx]!;
      let rowW = 0;
      for (let colIdx = 0; colIdx < row.length; colIdx += 1) {
        const sec = row[colIdx]!;
        if (rowIdx > 0 && colIdx === 0) {
          rowStartIds.add(sec.targetInfo.id);
        }
        rowIndexByTarget.set(sec.targetInfo.id, rowIdx);
        const showLockedPlaceholder =
          sec.targetInfo.engine === "peach" && sec.targetInfo.locked && !sec.hasCachedFrames;
        const secW = showLockedPlaceholder
          ? 390
          : (() => {
              const defaults = defaultCardDimensions(sec.targetInfo.id, sec.orientation);
              const cardsW = sec.screens.reduce((sum, screen) => {
                let maxScreenW = defaults.w;
                for (const st of activeStates) {
                  const vk = variantKey(sec.targetInfo.id, st.theme, sec.orientation, st.sessionId);
                  maxScreenW = Math.max(maxScreenW, screen.variants[vk]?.viewportWidth || 0);
                }
                return sum + maxScreenW;
              }, 0);
              const builtInW =
                cardsW + Math.max(0, sec.screens.length - 1) * BOARD_CARD_GAP + groupPadX;
              if (boardLayoutMode !== "grouped") return builtInW;
              const secSaved = visibleSavedStates.filter(
                (st) => st.target === sec.targetInfo.id && st.orientation === sec.orientation,
              );
              const byGroup = new Map<string, SavedScreenState[]>();
              for (const st of secSaved) {
                const g = st.group?.trim() || "Saved states";
                const list = byGroup.get(g) ?? [];
                list.push(st);
                byGroup.set(g, list);
              }
              let maxSavedGroupW = 0;
              for (const items of byGroup.values()) {
                const gw =
                  items.reduce((sum, st) => sum + Math.max(defaults.w, st.viewportWidth || 0), 0) +
                  Math.max(0, items.length - 1) * BOARD_CARD_GAP +
                  groupPadX;
                if (gw > maxSavedGroupW) maxSavedGroupW = gw;
              }
              return Math.max(builtInW, maxSavedGroupW);
            })();
        if (colIdx > 0) rowW += BOARD_SECTION_GAP;
        rowW += secW;
      }
      if (rowW > maxRowW) maxRowW = rowW;
    }
    return {
      rowStartIds,
      rowIndexByTarget,
      // Add generous buffer above widest row + stage padding so CSS flex-wrap only wraps at explicit breaks.
      stageWidth: Math.max(640, maxRowW + 512),
    };
  }, [boardRows, boardLayoutMode, activeStates, visibleSavedStates]);

  useEffect(() => {
    const measureLayout = () => {
      const desktopEl = desktopHeaderRef.current;
      const compactEl = compactHeaderRef.current;
      const activeEl =
        desktopEl && desktopEl.offsetHeight > 0
          ? desktopEl
          : compactEl && compactEl.offsetHeight > 0
            ? compactEl
            : null;
      if (activeEl) {
        const h = activeEl.offsetHeight;
        headerHeightRef.current = h;
        const bottom = Math.ceil(activeEl.getBoundingClientRect().bottom);
        headerBottomRef.current = bottom + 12;
      }
      const nextW = mainRef.current?.clientWidth || window.innerWidth;
      const nextH = mainRef.current?.clientHeight || window.innerHeight;
      setViewportSize((prev) =>
        prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH },
      );
    };
    measureLayout();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measureLayout);
      return () => window.removeEventListener("resize", measureLayout);
    }
    const ro = new ResizeObserver(measureLayout);
    if (desktopHeaderRef.current) ro.observe(desktopHeaderRef.current);
    if (compactHeaderRef.current) ro.observe(compactHeaderRef.current);
    if (mainRef.current) ro.observe(mainRef.current);
    window.addEventListener("resize", measureLayout);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measureLayout);
    };
  }, [data?.snapshot?.targets?.length]);

  const resetView = useCallback(
    (targetOverride?: string) => {
      const el = mainRef.current;
      const vw = el ? el.clientWidth : window.innerWidth;
      const vh = el ? el.clientHeight : window.innerHeight;
      const isCompact = vw < 1024;
      const topInset = getHeaderTopInset(vw);
      const bottomInset = isCompact ? 76 : 92;
      const availW = Math.max(240, vw - (isCompact ? 24 : 80));
      const availH = Math.max(240, vh - topInset - bottomInset);
      const effectiveTarget = targetOverride ?? target;
      const primaryTarget =
        effectiveTarget === "all" ? orderedAllTargets[0]?.id || "web-desktop" : effectiveTarget;
      const primaryOrient = getOrientation(primaryTarget);
      const dims = defaultCardDimensions(primaryTarget, primaryOrient);
      const stateCount = Math.max(1, activeStates.length);

      if (effectiveTarget === "all" && !isCompact && orderedAllTargets.length > 1) {
        const allScreens = data?.snapshot.screens ?? [];
        const allSections = orderedAllTargets.map((t) => {
          const orient = getOrientation(t.id, t.orientations);
          const screens = screensForTarget(allScreens, t);
          return {
            targetInfo: t,
            orientation: orient,
            screens,
            hasCachedFrames: sectionHasCachedFrames(t.id, orient, screens),
          };
        });
        const maxBandVisibleW = computeMaxBandVisibleW(vw, vh, topInset);
        const rows = groupBoardRows(allSections, {
          groupAll: true,
          isCompact: false,
          maxBandVisibleW,
        });
        const rowMetrics = rows.map((row) => {
          let rowH = 0;
          let prefixW = 0;
          let rowFirstVisibleW = 0;
          const sectionHeaderMetrics: { worldW: number; hdrBaseW: number }[] = [];
          for (let i = 0; i < row.length; i += 1) {
            const sec = row[i]!;
            const m = sectionCardMetrics(
              sec.targetInfo,
              sec.orientation,
              sec.screens.length,
              stateCount,
              boardLayoutMode,
              sec.hasCachedFrames,
            );
            const hdrBaseW =
              sec.targetInfo.engine === "peach" && sec.targetInfo.locked && sec.hasCachedFrames
                ? 390
                : 230;
            rowH = Math.max(rowH, m.cardH);
            sectionHeaderMetrics.push({ worldW: m.worldW, hdrBaseW });
            rowFirstVisibleW = Math.max(rowFirstVisibleW, prefixW + m.firstCardW);
            prefixW += m.worldW + BOARD_SECTION_GAP;
          }
          return { rowH, rowFirstVisibleW, sectionHeaderMetrics };
        });
        const maxRowFirstVisibleW = Math.max(
          dims.w,
          ...rowMetrics.map((rm) => rm.rowFirstVisibleW),
        );

        let fitZoom = 0.25;
        for (let pass = 0; pass < 3; pass++) {
          const desiredHdrScale = Math.min(
            4.2,
            Math.max(1, 0.78 / Math.max(fitZoom, MIN_BOARD_ZOOM)),
          );
          const totalH =
            rowMetrics.reduce((sum, rm) => {
              const rowHdrH = Math.max(
                ...rm.sectionHeaderMetrics.map((sm) => {
                  const s = Math.min(desiredHdrScale, Math.max(1, (sm.worldW - 16) / sm.hdrBaseW));
                  return Math.ceil(38 * s) + 12;
                }),
              );
              return sum + rm.rowH + rowHdrH;
            }, 0) +
            Math.max(0, rowMetrics.length - 1) * BOARD_ROW_GAP +
            48;
          fitZoom = Math.max(
            MIN_BOARD_ZOOM,
            Math.min(0.82, Math.min(availH / totalH, availW / (maxRowFirstVisibleW + 48))),
          );
        }
        setView({ zoom: fitZoom, x: 32, y: topInset });
        return;
      }

      const fitW = availW / (dims.w + (boardLayoutMode === "grouped" ? 76 : 32));
      const fitH = availH / (dims.h + (effectiveTarget === "all" ? 96 : 64));
      const fitZoom = Math.max(0.2, Math.min(isCompact ? 0.9 : 0.82, Math.min(fitW, fitH)));
      const padX = isCompact
        ? Math.max(12, Math.round((vw - dims.w * fitZoom) / 2 - 20 * fitZoom))
        : 40;
      setView({ zoom: fitZoom, x: padX, y: topInset });
    },
    [
      data,
      target,
      orderedAllTargets,
      getOrientation,
      getHeaderTopInset,
      activeStates.length,
      boardLayoutMode,
      sectionHasCachedFrames,
    ],
  );

  useEffect(() => {
    if (!data) return;
    const layoutSig = `${Boolean(data.sandbox?.mobileUnlocked)}:${boardRowsKey}:${viewportSize.w}x${viewportSize.h}:${data.snapshot.screens.length}`;
    if (!hasAutoFitRef.current) {
      hasAutoFitRef.current = true;
      prevLayoutSigRef.current = layoutSig;
      resetView();
      return;
    }
    if (
      prevLayoutSigRef.current !== null &&
      prevLayoutSigRef.current !== layoutSig &&
      target === "all" &&
      !userAdjustedViewRef.current &&
      !liveCard
    ) {
      prevLayoutSigRef.current = layoutSig;
      resetView("all");
      return;
    }
    prevLayoutSigRef.current = layoutSig;
  }, [data, target, boardRowsKey, viewportSize.w, viewportSize.h, liveCard, resetView]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const exitLiveCard = useCallback(() => {
    liveSessionSeqRef.current += 1;
    liveBridgeRef.current = null;
    mobilePointerRef.current = null;
    setMobileBusy(false);
    setLiveCard((prev) => {
      if (prev)
        void api("/api/live", { method: "POST", body: JSON.stringify({ active: false }) }).catch(
          () => {},
        );
      return null;
    });
  }, []);

  const markSignedInSessionAvailable = useCallback(
    (email?: string | null, fingerprint?: string) => {
      setData((prev) => {
        if (!prev) return prev;
        const existing = prev.snapshot.sessions.find((s) => s.id === "signed-in");
        if (existing?.hasSession && (!email || existing.email === email)) return prev;
        const nextSessions = existing
          ? prev.snapshot.sessions.map((s) =>
              s.id === "signed-in"
                ? {
                    ...s,
                    hasSession: true,
                    ...(email !== undefined ? { email } : {}),
                    ...(fingerprint ? { fingerprint } : {}),
                  }
                : s,
            )
          : [
              ...prev.snapshot.sessions,
              {
                id: "signed-in",
                label: "Signed in",
                hasSession: true,
                email: email ?? null,
                ...(fingerprint ? { fingerprint } : {}),
              },
            ];
        return {
          ...prev,
          snapshot: {
            ...prev.snapshot,
            sessions: nextSessions,
          },
        };
      });
    },
    [],
  );

  const pushIframeSession = useCallback(
    async (iframeWin: Window, targetOrigin: string, nextSessionId: string) => {
      if (!isLoopbackUrl(targetOrigin)) return false;
      if (nextSessionId === "signed-in") {
        const res = await api<{
          ok?: boolean;
          hasSession?: boolean;
          email?: string | null;
          fingerprint?: string;
          tokens?: { accessToken: string; refreshToken: string } | null;
        }>("/api/session/tokens?auto=1");
        if (!res.hasSession || !res.tokens) return false;
        markSignedInSessionAvailable(res.email ?? null, res.fingerprint);
        iframeWin.postMessage(
          {
            type: "disposabl-canvas:set-session",
            sessionId: "signed-in",
            tokens: res.tokens,
          },
          targetOrigin,
        );
        return true;
      }
      iframeWin.postMessage(
        {
          type: "disposabl-canvas:set-session",
          sessionId: "signed-out",
          tokens: null,
        },
        targetOrigin,
      );
      return true;
    },
    [markSignedInSessionAvailable],
  );

  const focusScreen = useCallback(
    (
      routeOrId: string,
      screensOverride?: ScreenInfo[],
      targetOverride?: string,
      cardKeyOverride?: string,
    ) => {
      const list = screensOverride ?? data?.snapshot.screens ?? [];
      const match = list.find((s) => s.route === routeOrId || s.id === routeOrId);
      if (!match) return false;
      const tgt = targetOverride ?? (target === "all" ? orderedAllTargets[0]?.id : target);
      const el =
        (cardKeyOverride ? screenCardRefs.current[cardKeyOverride] : null) ??
        (tgt ? screenCardRefs.current[`${tgt}:${match.id}`] : null) ??
        Object.entries(screenCardRefs.current).find(
          ([k, v]) => v && k.endsWith(`:${match.id}`),
        )?.[1] ??
        null;
      if (!el) return false;
      const viewportW = mainRef.current?.clientWidth || window.innerWidth;
      const topInset = getHeaderTopInset(viewportW);
      const stageRect = stageRef.current?.getBoundingClientRect() ?? null;
      const elRect = el.getBoundingClientRect();
      userAdjustedViewRef.current = true;
      setView((v) => {
        const worldX = stageRect ? (elRect.left - stageRect.left) / v.zoom : el.offsetLeft;
        const worldY = stageRect ? (elRect.top - stageRect.top) / v.zoom : el.offsetTop;
        const worldW = stageRect ? elRect.width / v.zoom : el.offsetWidth;
        const fitCardZoom = Math.max(MIN_BOARD_ZOOM, (viewportW - 24) / Math.max(worldW, 1));
        const nextZoom = v.zoom < 0.45 ? Math.max(v.zoom, Math.min(0.65, fitCardZoom)) : v.zoom;
        return {
          zoom: nextZoom,
          x: Math.round(viewportW / 2 - (worldX + worldW / 2) * nextZoom),
          y: Math.round(topInset - worldY * nextZoom),
        };
      });
      return true;
    },
    [data, target, orderedAllTargets, getHeaderTopInset],
  );

  const preloadFrameFile = useCallback(async (frameFile?: string | null) => {
    if (!frameFile) return;
    const pre = new Image();
    pre.src = `/api/objects/${encodeURIComponent(frameFile)}`;
    try {
      if (typeof pre.decode === "function") await pre.decode();
    } catch {
      /* ignore decode errors and fall back to normal render */
    }
  }, []);

  const fallbackNavigateMobile = useCallback(
    async (opts: {
      sessionId: number;
      authSessionId?: string;
      route: string;
      target: string;
      theme: Theme;
      orientation: string;
    }) => {
      if (liveSessionSeqRef.current !== opts.sessionId) return;
      setMobileBusy(true);
      try {
        const navRes = await api<{
          ok: boolean;
          frameFile?: string;
          viewportWidth?: number;
          viewportHeight?: number;
          devicePtW?: number;
          devicePtH?: number;
          runtimeError?: string | null;
        }>("/api/interact", {
          method: "POST",
          body: JSON.stringify({
            route: opts.route,
            navigateRoute: true,
            target: opts.target,
            theme: opts.theme,
            orientation: opts.orientation,
            sessionId: opts.authSessionId || "signed-out",
            preserveSession: true,
            steps: [],
          }),
        });
        if (navRes.frameFile) await preloadFrameFile(navRes.frameFile);
        setLiveCard((prev) =>
          prev && prev.sessionId === opts.sessionId
            ? {
                ...prev,
                overrideFrameFile: navRes.frameFile ?? prev.overrideFrameFile,
                overrideRuntimeError: navRes.runtimeError ?? null,
                width: navRes.viewportWidth || prev.width,
                height: navRes.viewportHeight || prev.height,
                devicePtW: navRes.devicePtW || prev.devicePtW,
                devicePtH: navRes.devicePtH || prev.devicePtH,
              }
            : prev,
        );
      } catch (navErr) {
        if (liveSessionSeqRef.current === opts.sessionId) {
          showToast(navErr instanceof Error ? navErr.message : `Failed opening ${opts.route}`);
          exitLiveCard();
        }
      } finally {
        if (liveSessionSeqRef.current === opts.sessionId) setMobileBusy(false);
      }
    },
    [preloadFrameFile, showToast, exitLiveCard],
  );

  const schedulePeachLiveSync = useCallback(
    (
      liveSeq: number,
      opts: {
        target: string;
        orientation: string;
        route: string;
        theme: Theme;
        sessionId: string;
      },
    ) => {
      setTimeout(() => {
        if (liveSessionSeqRef.current !== liveSeq) return;
        void api("/api/live/peach-sync", {
          method: "POST",
          body: JSON.stringify(opts),
        }).catch(() => {});
      }, 1500);
    },
    [],
  );

  const openLiveForScreen = useCallback(
    async (
      screen: ScreenInfo,
      frame: VariantFrame | null,
      overrides?: {
        target?: string;
        orientation?: string;
        theme?: Theme;
        sessionId?: string;
        sandboxOverride?: SandboxState | null;
      },
    ) => {
      const tgt =
        overrides?.target ??
        (target === "all" ? orderedAllTargets[0]?.id || "web-desktop" : target);
      const orient = overrides?.orientation ?? getOrientation(tgt);
      const th = overrides?.theme ?? theme;
      const effectiveAuthSession = overrides?.sessionId ?? sessionId;
      const screenKey = `${tgt}:${screen.id}`;
      const cardKey = stateCardKey(tgt, screen.id, th, effectiveAuthSession);
      const tgtInfo = data?.snapshot.targets.find((t) => t.id === tgt);
      if (tgt === "macos" || (tgtInfo && !targetSupportsLive(tgtInfo))) {
        showToast(
          "macOS shows native screenshots for commenting (live simulation is unavailable).",
        );
        return false;
      }
      const isPeach = tgtInfo?.engine === "peach";
      const requireCoepProxy = !isPeach && isCoepIsolated && !SUPPORTS_CREDENTIALLESS_IFRAME;
      const fallback = defaultCardDimensions(tgt, orient);
      const effectiveSandbox = overrides?.sandboxOverride ?? data?.sandbox;
      // Reserve sequence upfront before any async /api/dev-server/ensure await so a slow
      // earlier request can never supersede a newer Live selection or Exit Live action.
      const nextSessionId = ++liveSessionSeqRef.current;
      liveBridgeRef.current = null;

      // Optimistically enter live mode immediately for unlocked mobile simulators backed by
      // cloud sandbox or local :7670 stream service (skip when using direct local Peach bridge
      // without :7670 so we open the Peach iframe cleanly instead of hitting 404 /api/live/stream).
      if (
        isPeach &&
        effectiveSandbox?.mobileUnlocked &&
        effectiveSandbox?.localMode !== "peach-daemon"
      ) {
        const streamQs = new URLSearchParams({
          target: tgt,
          orientation: orient,
          route: screen.route,
          theme: th,
          sessionId: effectiveAuthSession,
          s: String(nextSessionId),
        });
        setHoverNode(null);
        setMobileInputText("");
        setMobileBusy(false);
        mobilePointerRef.current = null;
        setLiveCard({
          sessionId: nextSessionId,
          authSessionId: effectiveAuthSession,
          screenKey,
          cardKey,
          screenId: screen.id,
          route: screen.route,
          target: tgt,
          theme: th,
          orientation: orient,
          kind: "mobile-remote",
          liveKind: "remote-sandbox",
          url: null,
          streamUrl: `/api/live/stream?${streamQs.toString()}`,
          streamActive: false,
          streamFailed: false,
          width: frame?.viewportWidth || fallback.w,
          height: frame?.viewportHeight || fallback.h,
          devicePtW:
            frame?.devicePtW ||
            (tgt === "ios-duo" && orient !== "closed"
              ? 951
              : tgt === "ios-duo"
                ? 466
                : tgt === "android"
                  ? 360
                  : 402),
          devicePtH:
            frame?.devicePtH ||
            (tgt === "ios-duo" && orient !== "closed"
              ? 669
              : tgt === "ios-duo"
                ? 678
                : tgt === "android"
                  ? 808
                  : 874),
          overrideFrameFile: null,
          overrideRuntimeError: null,
        });
        void api("/api/live", {
          method: "POST",
          body: JSON.stringify({ active: true, target: tgt, orientation: orient }),
        }).catch(() => {});
        // Run /api/dev-server/ensure in the background so clicks never block on it.
        void api<{ liveKind: string; interactive: boolean; liveUrl: string | null }>(
          "/api/dev-server/ensure",
          {
            method: "POST",
            body: JSON.stringify({
              target: tgt,
              orientation: orient,
              sessionId: effectiveAuthSession,
              route: screen.route,
              theme: th,
              requireCoepProxy: false,
            }),
          },
        )
          .then((res) => {
            if (liveSessionSeqRef.current !== nextSessionId) return;
            if (res.liveKind === "peach" && res.interactive && res.liveUrl) {
              setLiveCard((prev) =>
                prev && prev.sessionId === nextSessionId
                  ? {
                      ...prev,
                      kind: "iframe",
                      liveKind: "peach",
                      url: res.liveUrl,
                      streamUrl: null,
                      streamActive: false,
                    }
                  : prev,
              );
              schedulePeachLiveSync(nextSessionId, {
                target: tgt,
                orientation: orient,
                route: screen.route,
                theme: th,
                sessionId: effectiveAuthSession,
              });
            } else if (res.liveKind === "unavailable") {
              showToast("Interactive mode unavailable for this platform.");
              exitLiveCard();
            }
          })
          .catch(() => {
            /* keep optimistic stream / fallback active */
          });
        return true;
      }

      // Open loopback web live iframe directly with `#__canvas_live` so `WebCanvasAuthBridge` uses
      // isolated `InMemoryStorage` and syncs Signed-in/Signed-out live over `postMessage`. On Safari
      // (`requireCoepProxy === true`), skip the raw `devUrl` fast-path and open the COEP-compliant
      // loopback proxy origin returned by `/api/dev-server/ensure` with `#__canvas_live`.
      const tryOpenWebLiveBridge = async (devUrl?: string | null) => {
        if (!devUrl || !isLoopbackUrl(devUrl)) return false;
        let canUseLiveBridge = effectiveAuthSession !== "signed-in";
        if (effectiveAuthSession === "signed-in") {
          try {
            const tokRes = await api<{
              hasSession?: boolean;
              email?: string | null;
              fingerprint?: string;
              tokens?: { accessToken: string; refreshToken: string } | null;
            }>("/api/session/tokens?auto=1");
            if (liveSessionSeqRef.current !== nextSessionId) return false;
            canUseLiveBridge = Boolean(tokRes.hasSession && tokRes.tokens);
            if (canUseLiveBridge) {
              markSignedInSessionAvailable(tokRes.email ?? null, tokRes.fingerprint);
            }
          } catch {
            canUseLiveBridge = false;
          }
        }
        if (canUseLiveBridge) {
          const optimisticUrl = appendCanvasLiveHash(devUrl, screen.route);
          setHoverNode(null);
          setLiveCard({
            sessionId: nextSessionId,
            authSessionId: effectiveAuthSession,
            screenKey,
            cardKey,
            screenId: screen.id,
            route: screen.route,
            target: tgt,
            theme: th,
            orientation: orient,
            kind: "iframe",
            liveKind: "web",
            url: optimisticUrl,
            width: frame?.viewportWidth || fallback.w,
            height: frame?.viewportHeight || fallback.h,
          });
          return true;
        }
        return false;
      };
      if (!isPeach && !requireCoepProxy && data?.devUrl) {
        const opened = await tryOpenWebLiveBridge(data.devUrl);
        if (liveSessionSeqRef.current !== nextSessionId) return false;
        if (opened) {
          void api("/api/live", {
            method: "POST",
            body: JSON.stringify({ active: true, target: tgt, orientation: orient }),
          }).catch(() => {});
          return true;
        }
      }

      try {
        // For web targets where devUrl wasn't cached yet (initial open or after 5m idle stop),
        // or on Safari (`requireCoepProxy === true`), ensure the dev server / COEP loopback proxy
        // first so loopback Convex sessions still open via `#__canvas_live` + `WebCanvasAuthBridge`.
        let res = await api<{
          devUrl?: string | null;
          liveKind: string;
          interactive: boolean;
          liveUrl: string | null;
        }>("/api/dev-server/ensure", {
          method: "POST",
          body: JSON.stringify({
            target: tgt,
            orientation: orient,
            sessionId: !isPeach ? "signed-out" : effectiveAuthSession,
            route: screen.route,
            theme: th,
            requireCoepProxy,
          }),
        });
        if (liveSessionSeqRef.current !== nextSessionId) return false;
        if (!isPeach && effectiveAuthSession === "signed-in") {
          const opened = await tryOpenWebLiveBridge(
            requireCoepProxy ? res.liveUrl : res.devUrl || res.liveUrl,
          );
          if (liveSessionSeqRef.current !== nextSessionId) return false;
          if (opened) return true;
          res = await api<{
            devUrl?: string | null;
            liveKind: string;
            interactive: boolean;
            liveUrl: string | null;
          }>("/api/dev-server/ensure", {
            method: "POST",
            body: JSON.stringify({
              target: tgt,
              orientation: orient,
              sessionId: effectiveAuthSession,
              route: screen.route,
              theme: th,
              requireCoepProxy,
            }),
          });
          if (liveSessionSeqRef.current !== nextSessionId) return false;
        }
        if (res.liveKind === "remote-sandbox") {
          const streamQs = new URLSearchParams({
            target: tgt,
            orientation: orient,
            route: screen.route,
            theme: th,
            sessionId: effectiveAuthSession,
            s: String(nextSessionId),
          });
          void api("/api/live", {
            method: "POST",
            body: JSON.stringify({ active: true, target: tgt, orientation: orient }),
          }).catch(() => {});
          setHoverNode(null);
          setMobileInputText("");
          setMobileBusy(false);
          mobilePointerRef.current = null;
          setLiveCard({
            sessionId: nextSessionId,
            authSessionId: effectiveAuthSession,
            screenKey,
            cardKey,
            screenId: screen.id,
            route: screen.route,
            target: tgt,
            theme: th,
            orientation: orient,
            kind: "mobile-remote",
            liveKind: "remote-sandbox",
            url: null,
            streamUrl: `/api/live/stream?${streamQs.toString()}`,
            streamActive: false,
            streamFailed: false,
            width: frame?.viewportWidth || fallback.w,
            height: frame?.viewportHeight || fallback.h,
            devicePtW:
              frame?.devicePtW ||
              (tgt === "ios-duo" && orient !== "closed"
                ? 951
                : tgt === "ios-duo"
                  ? 466
                  : tgt === "android"
                    ? 360
                    : 402),
            devicePtH:
              frame?.devicePtH ||
              (tgt === "ios-duo" && orient !== "closed"
                ? 669
                : tgt === "ios-duo"
                  ? 678
                  : tgt === "android"
                    ? 808
                    : 874),
            overrideFrameFile: null,
            overrideRuntimeError: null,
          });
          return true;
        }
        if (!res.interactive || !res.liveUrl) {
          showToast("Interactive mode unavailable for this platform.");
          return false;
        }
        if (effectiveAuthSession === "signed-in" && res.liveKind === "web-auth-bootstrap") {
          markSignedInSessionAvailable();
        }
        const liveUrl =
          res.liveKind === "web" ? appendCanvasLiveHash(res.liveUrl, screen.route) : res.liveUrl;
        setHoverNode(null);
        setLiveCard({
          sessionId: nextSessionId,
          authSessionId: effectiveAuthSession,
          screenKey,
          cardKey,
          screenId: screen.id,
          route: screen.route,
          target: tgt,
          theme: th,
          orientation: orient,
          kind: "iframe",
          liveKind: res.liveKind,
          url: liveUrl,
          width: frame?.viewportWidth || fallback.w,
          height: frame?.viewportHeight || fallback.h,
        });
        if (res.liveKind === "peach") {
          schedulePeachLiveSync(nextSessionId, {
            target: tgt,
            orientation: orient,
            route: screen.route,
            theme: th,
            sessionId: effectiveAuthSession,
          });
        }
        return true;
      } catch (err) {
        if (liveSessionSeqRef.current === nextSessionId) {
          showToast(err instanceof Error ? err.message : "Failed starting live preview");
        }
        return false;
      }
    },
    [
      target,
      orderedAllTargets,
      getOrientation,
      theme,
      sessionId,
      data,
      showToast,
      exitLiveCard,
      markSignedInSessionAvailable,
      schedulePeachLiveSync,
      isCoepIsolated,
    ],
  );

  const loadState = useCallback(async () => {
    const startEpoch = boardConfigEpochRef.current;
    try {
      const next = await api<ApiState>("/api/state");
      setData(next);
      if (
        next.boardConfig &&
        typeof next.boardConfig === "object" &&
        boardConfigPendingRef.current === 0 &&
        boardConfigEpochRef.current === startEpoch
      ) {
        const incoming: BoardConfig = {
          layout: next.boardConfig.layout === "grouped" ? "grouped" : "stacked",
          sessions: normalizeSessions(next.boardConfig.sessions, ["signed-out"]),
          themes: normalizeThemes(next.boardConfig.themes, [initialTheme]),
          showSavedStates:
            typeof next.boardConfig.showSavedStates === "boolean"
              ? next.boardConfig.showSavedStates
              : true,
          collapsedGroups: normalizeCollapsedGroups(next.boardConfig.collapsedGroups),
        };
        const incomingSig = boardConfigSignature(incoming);
        if (!hydratedBoardConfigRef.current) {
          hydratedBoardConfigRef.current = true;
          lastBoardConfigSigRef.current = incomingSig;
          boardConfigRef.current = incoming;
          setBoardLayoutMode(incoming.layout);
          setActiveSessions(incoming.sessions);
          setActiveThemes(incoming.themes);
          if (incoming.themes.length === 1) {
            setPreferredUiTheme(incoming.themes[0]!);
          }
          setShowSavedStates(incoming.showSavedStates);
          setCollapsedGroups(incoming.collapsedGroups);
        } else if (incomingSig !== lastBoardConfigSigRef.current) {
          lastBoardConfigSigRef.current = incomingSig;
          boardConfigRef.current = incoming;
          setBoardLayoutMode(incoming.layout);
          setActiveSessions(incoming.sessions);
          setActiveThemes(incoming.themes);
          if (incoming.themes.length === 1) {
            setPreferredUiTheme(incoming.themes[0]!);
          }
          setShowSavedStates(incoming.showSavedStates);
          setCollapsedGroups(incoming.collapsedGroups);
        }
      }
      const events =
        Array.isArray(next.viewEvents) && next.viewEvents.length
          ? next.viewEvents.filter((ev) => ev.seq > lastViewSeqRef.current)
          : next.view && next.view.seq > lastViewSeqRef.current
            ? [next.view]
            : [];
      if (events.length > 0) {
        const cur = viewDefaultsRef.current;
        let nextTarget = cur.target;
        let nextOrient: string | null = null;
        let nextTheme = cur.theme;
        let nextSession: SessionId = cur.sessionId === "signed-in" ? "signed-in" : "signed-out";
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
            if (ev.target !== nextTarget && !ev.orientation) nextOrient = null;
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
          if (ev.sessionId === "signed-out" || ev.sessionId === "signed-in") {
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
        if (themeChanged) {
          setPreferredUiTheme(nextTheme);
          setActiveThemes([nextTheme]);
        }
        if (orientChanged && nextOrient && nextTarget !== "all") {
          setTargetOrientation(nextTarget, nextOrient);
        }
        if (sessionChanged) setActiveSessions([nextSession]);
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
  }, [exitLiveCard, setTargetOrientation, initialTheme]);

  useEffect(() => {
    const pending = pendingViewRef.current;
    if (!pending || !data) return;
    pendingViewRef.current = null;
    const focusTarget =
      pending.target === "all" ? orderedAllTargets[0]?.id || "web-desktop" : pending.target;
    const focusSpec = data.snapshot.targets.find((t) => t.id === focusTarget);
    const liveOrient =
      pending.orientation && (!focusSpec || focusSpec.orientations.includes(pending.orientation))
        ? pending.orientation
        : getOrientation(focusTarget, focusSpec?.orientations);
    focusScreen(pending.route, data.snapshot.screens, focusTarget);
    if (pending.live === true) {
      const match = data.snapshot.screens.find(
        (s) => s.route === pending.route || s.id === pending.route,
      );
      if (match) {
        const effectiveSess = pending.sessionId;
        const key = variantKey(focusTarget, pending.theme, liveOrient, effectiveSess);
        void openLiveForScreen(match, match.variants[key] ?? null, {
          target: focusTarget,
          orientation: liveOrient,
          theme: pending.theme,
          sessionId: effectiveSess,
        });
      }
    }
  }, [data, orderedAllTargets, getOrientation, focusScreen, openLiveForScreen]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    setAppIconFailed(false);
  }, [theme]);

  const scheduleLoadState = useCallback(() => {
    if (loadStateInFlightRef.current) {
      loadStateQueuedRef.current = true;
      return;
    }
    loadStateInFlightRef.current = true;
    void loadState().finally(() => {
      loadStateInFlightRef.current = false;
      if (loadStateQueuedRef.current) {
        loadStateQueuedRef.current = false;
        scheduleLoadState();
      }
    });
  }, [loadState]);

  useEffect(() => {
    void loadState();
    if (typeof EventSource === "undefined") return;
    let es: EventSource | null = null;
    try {
      es = new EventSource("/api/events");
      es.onopen = () => setSseConnected(true);
      es.addEventListener("update", () => {
        scheduleLoadState();
      });
      es.onerror = () => {
        setSseConnected(false);
      };
    } catch {
      setSseConnected(false);
    }
    return () => {
      setSseConnected(false);
      es?.close();
    };
  }, [loadState, scheduleLoadState]);

  useEffect(() => {
    // When SSE is healthy, rely on push updates with only a gentle safety refresh;
    // when SSE is unavailable/disconnected, poll seamlessly at the existing cadence.
    const intervalMs = sseConnected ? 15_000 : data?.syncing ? 1200 : 2000;
    const t = setInterval(() => void scheduleLoadState(), intervalMs);
    return () => clearInterval(t);
  }, [scheduleLoadState, sseConnected, data?.syncing]);

  const balanceRefreshSeqRef = useRef(0);
  const balanceCheckedRef = useRef(false);
  balanceCheckedRef.current = Boolean(data?.sandbox?.balanceChecked);
  const refreshSandboxBalance = useCallback(
    async (force = true) => {
      const seq = ++balanceRefreshSeqRef.current;
      setRefreshingBalance(true);
      try {
        const res = await api<{ sandbox?: SandboxState }>(
          `/api/sandbox/status${force ? "?refresh=1" : ""}`,
        );
        if (seq !== balanceRefreshSeqRef.current) return;
        if (res?.sandbox) {
          setData((prev) => (prev ? { ...prev, sandbox: res.sandbox! } : prev));
        } else {
          await loadState();
        }
      } catch {
        /* keep current state */
      } finally {
        if (seq === balanceRefreshSeqRef.current) setRefreshingBalance(false);
      }
    },
    [loadState],
  );

  useEffect(() => {
    if (!sandboxModalOpen) return;
    if (data?.sandbox && !data.sandbox.localSandbox && data.sandbox.signedIn) {
      void refreshSandboxBalance(balanceCheckedRef.current);
    }
  }, [
    sandboxModalOpen,
    data?.sandbox?.localSandbox,
    data?.sandbox?.signedIn,
    refreshSandboxBalance,
  ]);

  useEffect(() => {
    if (!loginModalOpen) return;
    if (data?.sandbox && !data.sandbox.localSandbox && data.sandbox.signedIn) {
      void refreshSandboxBalance(balanceCheckedRef.current);
    }
  }, [loginModalOpen, data?.sandbox?.localSandbox, data?.sandbox?.signedIn, refreshSandboxBalance]);

  useEffect(() => {
    if (data?.sandbox?.localSandbox && loginModalOpen) {
      setLoginModalOpen(false);
    }
  }, [data?.sandbox?.localSandbox, loginModalOpen]);

  // Belt-and-suspenders fallback polling while device browser login is in flight alongside SSE
  useEffect(() => {
    if (data?.sandbox?.localSandbox) return;
    if (!data?.sandbox?.loggingIn && !connectingSandbox) return;
    const t = window.setInterval(() => void scheduleLoadState(), 2500);
    return () => window.clearInterval(t);
  }, [data?.sandbox?.localSandbox, data?.sandbox?.loggingIn, connectingSandbox, scheduleLoadState]);

  const prevLoggingInRef = useRef(false);
  const prevSignedInRef = useRef<boolean | null>(null);
  useEffect(() => {
    const curSignedIn = Boolean(data?.sandbox?.signedIn);
    const curLoggingIn = Boolean(data?.sandbox?.loggingIn);
    if (
      prevSignedInRef.current === false &&
      prevLoggingInRef.current &&
      curSignedIn &&
      !data?.sandbox?.localSandbox
    ) {
      setLocalLoginError(null);
      if (!loginModalOpen && !sandboxModalOpen) {
        showToast("Signed in to Disposabl");
      }
    }
    prevLoggingInRef.current = curLoggingIn;
    if (data?.sandbox) prevSignedInRef.current = curSignedIn;
  }, [
    data?.sandbox?.signedIn,
    data?.sandbox?.loggingIn,
    data?.sandbox?.localSandbox,
    loginModalOpen,
    sandboxModalOpen,
    showToast,
  ]);

  const handleStartDisposablLogin = useCallback(
    async (opts?: { openBrowser?: boolean }) => {
      setStartingLogin(true);
      setLocalLoginError(null);
      try {
        const res = await api<{
          ok: boolean;
          cancelled?: boolean;
          status?: SandboxState;
          sandbox?: SandboxState;
          error?: string;
        }>("/api/sandbox/login", {
          method: "POST",
          body: JSON.stringify({ openBrowser: opts?.openBrowser !== false }),
        });
        const nextSb = res.status ?? res.sandbox;
        if (nextSb) {
          setData((prev) => (prev ? { ...prev, sandbox: { ...prev.sandbox, ...nextSb } } : prev));
        }
        if (res.cancelled) {
          setLocalLoginError(null);
        }
        await loadState();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to start Disposabl sign-in";
        setLocalLoginError(msg);
        showToast(msg);
        await loadState();
      } finally {
        setStartingLogin(false);
      }
    },
    [loadState, showToast],
  );

  const handleCancelDisposablLogin = useCallback(async () => {
    setCancellingLogin(true);
    setLocalLoginError(null);
    try {
      const res = await api<{
        ok: boolean;
        status?: SandboxState;
        sandbox?: SandboxState;
      }>("/api/sandbox/login/cancel", { method: "POST" });
      const nextSb = res.status ?? res.sandbox;
      if (nextSb) {
        setData((prev) => (prev ? { ...prev, sandbox: { ...prev.sandbox, ...nextSb } } : prev));
      }
      await loadState();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to cancel sign-in");
    } finally {
      setCancellingLogin(false);
    }
  }, [loadState, showToast]);

  const handleCopyLoginUrl = useCallback(
    async (url: string) => {
      try {
        await navigator.clipboard.writeText(url);
        setCopiedLoginLink(true);
        showToast("Approval link copied");
        window.setTimeout(() => setCopiedLoginLink(false), 1800);
      } catch {
        showToast("Copy failed — open the approval link directly");
      }
    },
    [showToast],
  );

  const sendMobileSteps = useCallback(
    async (steps: Record<string, unknown>[], extra?: { navigateRoute?: boolean }) => {
      if (!liveCard || liveCard.kind !== "mobile-remote") return;
      const reqSessionId = liveCard.sessionId;
      const reqTarget = liveCard.target;
      const reqTheme = liveCard.theme;
      const reqOrientation = liveCard.orientation;
      const reqRoute = liveCard.route;
      const useLiveInputFastPath =
        Boolean(liveCard.streamActive && !liveCard.streamFailed) &&
        !extra?.navigateRoute &&
        steps.length > 0;

      // Fast <100ms hot path when MJPEG live stream is active:
      // no UI "Updating…" lock, no theme resend, no loadState() / overrideFrameFile reset!
      if (useLiveInputFastPath) {
        try {
          const res = await api<{
            ok?: boolean;
            error?: string;
            stepResults?: Array<{ action?: string; ok?: boolean; output?: string }>;
          }>("/api/live/input", {
            method: "POST",
            body: JSON.stringify({
              target: reqTarget,
              orientation: reqOrientation,
              steps,
            }),
          });
          if (liveSessionSeqRef.current !== reqSessionId) return;
          const failedStep = Array.isArray(res?.stepResults)
            ? res.stepResults.find((r) => r && r.ok === false)
            : undefined;
          if (res && (res.ok === false || Boolean(failedStep))) {
            showToast(res.error || failedStep?.output || "Live input failed");
            return;
          }
          return;
        } catch {
          if (liveSessionSeqRef.current !== reqSessionId) return;
          // Stream input unavailable — fall back cleanly to /api/interact PNG path below
          setLiveCard((prev) =>
            prev && prev.sessionId === reqSessionId
              ? { ...prev, streamActive: false, streamFailed: true }
              : prev,
          );
        }
      }

      if (mobileBusy) return;
      setMobileBusy(true);
      try {
        const res = await api<{
          ok: boolean;
          error?: string;
          frameFile?: string;
          viewportWidth?: number;
          viewportHeight?: number;
          devicePtW?: number;
          devicePtH?: number;
          runtimeError?: string | null;
          errors?: string;
          stepResults?: Array<{ action?: string; ok?: boolean; output?: string }>;
        }>("/api/interact", {
          method: "POST",
          body: JSON.stringify({
            route: reqRoute,
            navigateRoute: Boolean(extra?.navigateRoute),
            target: reqTarget,
            theme: reqTheme,
            orientation: reqOrientation,
            sessionId: liveCard.authSessionId || sessionId || "signed-out",
            preserveSession: true,
            steps,
          }),
        });
        if (res.frameFile) await preloadFrameFile(res.frameFile);
        setLiveCard((prev) =>
          prev &&
          prev.kind === "mobile-remote" &&
          prev.sessionId === reqSessionId &&
          prev.target === reqTarget &&
          prev.theme === reqTheme &&
          prev.orientation === reqOrientation
            ? {
                ...prev,
                overrideFrameFile: res.frameFile ?? prev.overrideFrameFile,
                overrideRuntimeError: res.runtimeError ?? null,
                width: res.viewportWidth || prev.width,
                height: res.viewportHeight || prev.height,
                devicePtW: res.devicePtW || prev.devicePtW,
                devicePtH: res.devicePtH || prev.devicePtH,
              }
            : prev,
        );
        const failedStep = Array.isArray(res?.stepResults)
          ? res.stepResults.find((r) => r && r.ok === false)
          : undefined;
        if (
          liveSessionSeqRef.current === reqSessionId &&
          (res.ok === false || Boolean(failedStep))
        ) {
          showToast(res.error || failedStep?.output || "Mobile simulator interaction failed");
        }
      } catch (err) {
        if (liveSessionSeqRef.current === reqSessionId) {
          showToast(err instanceof Error ? err.message : "Mobile simulator interaction failed");
        }
      } finally {
        if (liveSessionSeqRef.current === reqSessionId) {
          setMobileBusy(false);
        }
      }
    },
    [mobileBusy, liveCard, preloadFrameFile, showToast],
  );

  // Live web iframe postMessage auth bridge listener
  useEffect(() => {
    if (!liveCard || liveCard.kind !== "iframe") return;
    const activeLiveId = liveCard.sessionId;
    const activeAuthSession = liveCard.authSessionId || sessionId;
    const onMessage = (event: MessageEvent) => {
      const iframeWin = liveIframeRef.current?.contentWindow;
      if (!iframeWin || event.source !== iframeWin) return;
      if (!isLoopbackUrl(event.origin)) return;
      if (
        event.data &&
        typeof event.data === "object" &&
        event.data.type === "disposabl-canvas:ready"
      ) {
        liveBridgeRef.current = { sessionId: activeLiveId, origin: event.origin };
        void pushIframeSession(iframeWin, event.origin, activeAuthSession).catch(() => {});
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [liveCard?.sessionId, liveCard?.kind, liveCard?.authSessionId, sessionId, pushIframeSession]);

  // Sync live web iframe session in-place via postMessage when supported, or exit live card on view changes
  useEffect(() => {
    if (!liveCard) return;
    const curOrient = getOrientation(liveCard.target);
    const liveAuthSess = (liveCard.authSessionId || "signed-out") as SessionId;
    const signedInCleared =
      liveAuthSess === "signed-in" &&
      data?.snapshot.sessions.find((s) => s.id === "signed-in")?.hasSession === false;
    const liveGroupKey = `${liveCard.target}:state:${liveCard.theme}:${liveAuthSess}`;
    const groupCollapsed = boardLayoutMode === "grouped" && collapsedGroups.includes(liveGroupKey);
    const structuralChange =
      (target !== "all" && liveCard.target !== target) ||
      !activeThemes.includes(liveCard.theme) ||
      liveCard.orientation !== curOrient ||
      signedInCleared ||
      groupCollapsed;
    if (structuralChange) {
      exitLiveCard();
      return;
    }
    if (!activeSessions.includes(liveAuthSess)) {
      if (activeSessions.length === 1) {
        const expectedAuthSession = activeSessions[0]!;
        const bridge = liveBridgeRef.current;
        const iframeWin = liveIframeRef.current?.contentWindow;
        if (
          liveCard.kind === "iframe" &&
          bridge &&
          bridge.sessionId === liveCard.sessionId &&
          iframeWin
        ) {
          const liveSid = liveCard.sessionId;
          void pushIframeSession(iframeWin, bridge.origin, expectedAuthSession)
            .then((ok) => {
              if (liveSessionSeqRef.current !== liveSid) return;
              if (ok) {
                setLiveCard((prev) =>
                  prev && prev.sessionId === liveSid
                    ? {
                        ...prev,
                        authSessionId: expectedAuthSession,
                        cardKey: stateCardKey(
                          prev.target,
                          prev.screenId,
                          prev.theme,
                          expectedAuthSession,
                        ),
                      }
                    : prev,
                );
              } else {
                exitLiveCard();
              }
            })
            .catch(() => {
              if (liveSessionSeqRef.current === liveSid) exitLiveCard();
            });
          return;
        }
      }
      exitLiveCard();
    }
  }, [
    liveCard,
    data,
    target,
    activeThemes,
    activeSessions,
    boardLayoutMode,
    collapsedGroups,
    getOrientation,
    exitLiveCard,
    pushIframeSession,
  ]);

  // Process deferred focus requests after platform/theme/orientation switches mount the target card
  useEffect(() => {
    const req = pendingFocusRef.current;
    if (!req || !data) return;
    if (target !== "all" && target !== req.target) return;
    if (req.orientation && getOrientation(req.target) !== req.orientation) return;
    const raf = requestAnimationFrame(() => {
      focusScreen(req.route, data.snapshot.screens, req.target, req.cardKey) ||
        focusScreen(req.screenId, data.snapshot.screens, req.target, req.cardKey);
      if (pendingFocusRef.current === req) pendingFocusRef.current = null;
    });
    return () => cancelAnimationFrame(raf);
  }, [
    data,
    target,
    activeThemes,
    activeSessions,
    showSavedStates,
    boardLayoutMode,
    collapsedGroups,
    orientationsByTarget,
    getOrientation,
    focusScreen,
  ]);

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
        background?: boolean;
        targetOverride?: string;
        orientOverride?: string;
        themeOverride?: Theme;
        themesOverride?: Theme[];
        sessionOverride?: string;
        sessionsOverride?: string[];
      } = {},
    ) => {
      const tgt = opts.targetOverride ?? target;
      const themesToSync =
        opts.themesOverride && opts.themesOverride.length > 0
          ? opts.themesOverride
          : opts.themeOverride
            ? [opts.themeOverride]
            : activeThemes;
      const availableSessions = activeSessions.filter(
        (s) => s === "signed-out" || Boolean(signedInSessionInfo?.hasSession),
      );
      const fallbackSessions = availableSessions.length > 0 ? availableSessions : ["signed-out"];
      const sessionsToSync =
        opts.sessionsOverride && opts.sessionsOverride.length > 0
          ? opts.sessionsOverride
          : opts.sessionOverride
            ? [opts.sessionOverride]
            : fallbackSessions;
      const primaryTheme = themesToSync[0] ?? theme;
      const primarySession = sessionsToSync[0] ?? sessionId;
      const background = opts.background !== false;
      try {
        if (tgt === "all") {
          await api("/api/sync", {
            method: "POST",
            body: JSON.stringify({
              all: true,
              background,
              fresh: Boolean(opts.fresh),
              theme: primaryTheme,
              themes: themesToSync,
              sessionId: primarySession,
              sessions: sessionsToSync,
            }),
          });
        } else {
          const or = opts.orientOverride ?? getOrientation(tgt);
          await api("/api/sync", {
            method: "POST",
            body: JSON.stringify({
              background,
              fresh: Boolean(opts.fresh),
              targets: [tgt],
              theme: primaryTheme,
              themes: themesToSync,
              orientations: [or],
              sessionId: primarySession,
              sessions: sessionsToSync,
            }),
          });
        }
        await loadState();
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Sync failed");
      }
    },
    [
      target,
      activeThemes,
      activeSessions,
      signedInSessionInfo?.hasSession,
      theme,
      sessionId,
      getOrientation,
      loadState,
      showToast,
    ],
  );

  // Auto-sync ALL active states across ALL visible unlocked platforms missing cached frames
  const lastAutoSyncRef = useRef<Record<string, string>>({});
  useEffect(() => {
    if (!data) return;
    const syncingSet = new Set(data.syncingTargets ?? []);
    for (const sec of boardSections) {
      if (sec.targetInfo.locked) continue;
      if (liveCard?.target === sec.targetInfo.id) continue;
      if (syncingSet.has(sec.targetInfo.id)) continue;
      const missingStates: ActiveBoardState[] = [];
      for (const st of activeStates) {
        const sessInfo = data.snapshot.sessions.find((s) => s.id === st.sessionId);
        if (sessInfo && !sessInfo.hasSession) continue;
        const vk = variantKey(sec.targetInfo.id, st.theme, sec.orientation, st.sessionId);
        if (sec.screens.some((s) => !s.variants[vk])) {
          missingStates.push(st);
        }
      }
      if (missingStates.length === 0) {
        delete lastAutoSyncRef.current[sec.targetInfo.id];
        continue;
      }
      const missingThemes = [...new Set(missingStates.map((st) => st.theme))];
      const missingSessions = [...new Set(missingStates.map((st) => st.sessionId))];
      const sig = `${sec.orientation}|${missingStates.map((st) => st.key).join(",")}|${sec.screens.length}|${data.snapshot.appFingerprint || ""}|${signedInSessionInfo?.fingerprint || ""}`;
      if (lastAutoSyncRef.current[sec.targetInfo.id] !== sig) {
        lastAutoSyncRef.current[sec.targetInfo.id] = sig;
        void triggerSync({
          targetOverride: sec.targetInfo.id,
          orientOverride: sec.orientation,
          themesOverride: missingThemes,
          sessionsOverride: missingSessions,
        });
      }
    }
  }, [
    data,
    boardSections,
    activeStates,
    signedInSessionInfo?.fingerprint,
    liveCard?.target,
    triggerSync,
  ]);

  // Preload DOM nodes for inspect mode across all visible sections, active states & saved states
  useEffect(() => {
    if (tool !== "comment" || !data) return;
    const filesToLoad = new Set<string>();
    for (const sec of boardSections) {
      for (const st of activeStates) {
        const vk = variantKey(sec.targetInfo.id, st.theme, sec.orientation, st.sessionId);
        for (const s of sec.screens) {
          const f = s.variants[vk]?.nodesFile;
          if (f && !nodesCache[f]) filesToLoad.add(f);
        }
      }
    }
    for (const st of visibleSavedStates) {
      if (st.nodesFile && !nodesCache[st.nodesFile]) {
        filesToLoad.add(st.nodesFile);
      }
    }
    for (const f of filesToLoad) {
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
  }, [tool, data, boardSections, activeStates, visibleSavedStates, nodesCache]);

  // Clear uncaptured pointer drags/touches if released over a floating overlay or outside <main>
  useEffect(() => {
    const onGlobalPointerEnd = (e: PointerEvent) => {
      if (!pointersRef.current.has(e.pointerId)) return;
      pointersRef.current.delete(e.pointerId);
      if (pointersRef.current.size < 2) pinchRef.current = null;
      if (pointersRef.current.size === 0 || dragRef.current?.pointerId === e.pointerId) {
        dragRef.current = null;
      }
    };
    window.addEventListener("pointerup", onGlobalPointerEnd);
    window.addEventListener("pointercancel", onGlobalPointerEnd);
    return () => {
      window.removeEventListener("pointerup", onGlobalPointerEnd);
      window.removeEventListener("pointercancel", onGlobalPointerEnd);
    };
  }, []);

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
        userAdjustedViewRef.current = true;
        setView((v) => ({ ...v, x: v.x - dy }));
      } else {
        userAdjustedViewRef.current = true;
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

  // Keyboard shortcuts (Esc dismisses in priority order; Cmd/Ctrl+K opens screen jump; V/C switches tools; Cmd/Ctrl +/-/0 zooms)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setJumpOpen((open) => {
          const next = !open;
          if (next) {
            setJumpQuery("");
            setJumpIndex(0);
          }
          return next;
        });
        return;
      }
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        if (jumpOpen) {
          setJumpOpen(false);
          return;
        }
        if (saveStateOpen) {
          setSaveStateOpen(false);
          return;
        }
        if (editSavedState) {
          setEditSavedState(null);
          return;
        }
        if (composer) {
          setComposer(null);
          return;
        }
        if (editingId) {
          setEditingId(null);
          return;
        }
        if (loginModalOpen) {
          closeLoginModal();
          return;
        }
        if (sandboxModalOpen) {
          closeSandboxModal();
          return;
        }
        if (mobileMenuOpen) {
          setMobileMenuOpen(false);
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
    jumpOpen,
    saveStateOpen,
    editSavedState,
    composer,
    editingId,
    loginModalOpen,
    closeLoginModal,
    sandboxModalOpen,
    closeSandboxModal,
    mobileMenuOpen,
    liveCard,
    tool,
    exitLiveCard,
    zoomAt,
    resetView,
  ]);

  const handleSelectAllPlatforms = useCallback(() => {
    exitLiveCard();
    setMobileMenuOpen(false);
    userAdjustedViewRef.current = false;
    setTarget("all");
    resetView("all");
  }, [exitLiveCard, resetView]);

  // Click mobile platform tab -> if cached frames exist, show them immediately;
  // otherwise auto-attach FREE if sandbox already running, else prompt Connect/Billing.
  const handleSelectPlatform = useCallback(
    async (t: TargetInfo) => {
      exitLiveCard();
      setMobileMenuOpen(false);
      const nextOrient = getOrientation(t.id, t.orientations);
      if (t.engine === "peach" && t.locked) {
        const screensForT = screensForTarget(data?.snapshot.screens ?? [], t);
        if (sectionHasCachedFrames(t.id, nextOrient, screensForT)) {
          setTarget(t.id);
          setTargetOrientation(t.id, nextOrient);
          resetView(t.id);
          return;
        }
        setPendingMobileTarget(t.id);
        pendingLiveRequestRef.current = null;
        showToast(`Checking Disposabl sandbox for ${t.label}…`);
        try {
          const qs = new URLSearchParams({
            check: "1",
            refresh: "1",
            target: t.id,
            orientation: nextOrient,
            theme,
          });
          const check = await api<{ sandbox: SandboxState }>(`/api/sandbox/status?${qs}`);
          await loadState();
          if (check.sandbox.mobileUnlocked) {
            setTarget(t.id);
            setTargetOrientation(t.id, nextOrient);
            setPendingMobileTarget(null);
            resetView(t.id);
            showToast(`Connected to running sandbox — loading ${t.label}`);
            return;
          }
        } catch {
          /* fall through to modal */
        }
        setSandboxModalOpen(true);
        return;
      }
      setTarget(t.id);
      setTargetOrientation(t.id, nextOrient);
      resetView(t.id);
    },
    [
      data?.snapshot.screens,
      sectionHasCachedFrames,
      getOrientation,
      setTargetOrientation,
      theme,
      exitLiveCard,
      loadState,
      resetView,
      showToast,
    ],
  );

  const handleConnectSandbox = useCallback(
    async (overrideReq?: PendingLiveRequest | null) => {
      const pendingLive = overrideReq ?? pendingLiveRequestRef.current;
      const preferredTarget =
        pendingLive?.target ||
        pendingMobileTarget ||
        (activeTargetInfo?.engine === "peach" ? target : "ios");
      const preferredSpec = data?.snapshot.targets.find((t) => t.id === preferredTarget);
      const preferredOrientation =
        pendingLive?.orientation || preferredSpec?.orientations[0] || "portrait";
      const preferredTheme = pendingLive?.theme || theme;
      balanceRefreshSeqRef.current += 1;
      setRefreshingBalance(false);
      setConnectingSandbox(true);
      try {
        const res = await api<{
          ok: boolean;
          cancelled?: boolean;
          sandbox: SandboxState;
          code?: string;
          billingUrl?: string;
          error?: string;
        }>("/api/sandbox/connect", {
          method: "POST",
          body: JSON.stringify({
            theme: preferredTheme,
            target: preferredTarget,
            orientation: preferredOrientation,
          }),
        });
        const refreshed = await loadState();
        if (res.cancelled) {
          return false;
        }
        if (res.sandbox?.mobileUnlocked) {
          setSandboxModalOpen(false);
          const liveReq = pendingLive;
          pendingLiveRequestRef.current = null;
          if (liveReq) {
            setPendingMobileTarget(null);
            const latestScreen =
              refreshed?.snapshot.screens.find(
                (s) => s.id === liveReq.screen.id || s.route === liveReq.screen.route,
              ) ?? liveReq.screen;
            const latestFrame =
              latestScreen.variants[
                variantKey(liveReq.target, liveReq.theme, liveReq.orientation, liveReq.sessionId)
              ] ?? liveReq.frame;
            showToast(`Connected — opening ${latestScreen.label} live`);
            void openLiveForScreen(latestScreen, latestFrame, {
              target: liveReq.target,
              orientation: liveReq.orientation,
              theme: liveReq.theme,
              sessionId: liveReq.sessionId,
              sandboxOverride: res.sandbox,
            });
            return true;
          }
          if (pendingMobileTarget) {
            setTarget(preferredTarget);
            setTargetOrientation(preferredTarget, preferredOrientation);
          }
          setPendingMobileTarget(null);
          showToast(
            `Mobile sandbox connected — loading ${preferredSpec?.label || "mobile simulators"}`,
          );
          return true;
        }
        return false;
      } catch (err) {
        const apiErr = err as ApiError;
        const errSandbox = apiErr?.data?.sandbox as SandboxState | undefined;
        const errBillingUrl =
          typeof apiErr?.data?.billingUrl === "string" ? apiErr.data.billingUrl : undefined;
        const isCreditsError =
          apiErr?.status === 402 ||
          apiErr?.code === "OUT_OF_CREDITS" ||
          errSandbox?.disconnectedReason === "credits";
        if (errSandbox) {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  sandbox: {
                    ...prev.sandbox,
                    ...errSandbox,
                    ...(errBillingUrl ? { billingUrl: errBillingUrl } : {}),
                  },
                }
              : prev,
          );
        }
        await loadState();
        setSandboxModalOpen(true);
        if (isCreditsError) {
          showToast("Out of Disposabl credits — top up in Billing to launch live simulators");
        } else {
          showToast(err instanceof Error ? err.message : "Failed to connect sandbox");
        }
        return false;
      } finally {
        setConnectingSandbox(false);
      }
    },
    [
      theme,
      pendingMobileTarget,
      activeTargetInfo,
      target,
      data,
      loadState,
      setTargetOrientation,
      openLiveForScreen,
      showToast,
    ],
  );

  // Seamless click-to-live handler: unlocked targets open immediately; locked mobile screens
  // check status/credits -> auto-connect when signed in with credits -> or open Sign-in / Top-up modal
  // and auto-open the clicked screen once connected.
  const handleRequestLiveForScreen = useCallback(
    async (
      screen: ScreenInfo,
      frame: VariantFrame | null,
      overrides?: { target?: string; orientation?: string; theme?: Theme; sessionId?: string },
    ) => {
      const tgt =
        overrides?.target ??
        (target === "all" ? orderedAllTargets[0]?.id || "web-desktop" : target);
      const orient = overrides?.orientation ?? getOrientation(tgt);
      const th = overrides?.theme ?? theme;
      const effectiveAuthSession = overrides?.sessionId ?? sessionId;
      const tgtInfo = data?.snapshot.targets.find((t) => t.id === tgt);
      if (!(tgtInfo?.engine === "peach" && tgtInfo.locked)) {
        return openLiveForScreen(screen, frame, overrides);
      }
      if (connectingLiveRef.current) return false;
      connectingLiveRef.current = true;
      const req: PendingLiveRequest = {
        screen,
        frame,
        target: tgt,
        orientation: orient,
        theme: th,
        sessionId: effectiveAuthSession,
      };
      pendingLiveRequestRef.current = req;
      setPendingMobileTarget(tgt);
      try {
        showToast(`Checking Disposabl cloud simulator for ${tgtInfo.label}…`);
        const qs = new URLSearchParams({
          check: "1",
          refresh: "1",
          target: tgt,
          orientation: orient,
          theme: th,
        });
        const check = await api<{ sandbox: SandboxState }>(`/api/sandbox/status?${qs}`);
        await loadState();
        if (check.sandbox.mobileUnlocked) {
          pendingLiveRequestRef.current = null;
          setPendingMobileTarget(null);
          showToast(`Connected to running sandbox — opening ${screen.label} live`);
          return openLiveForScreen(screen, frame, {
            target: tgt,
            orientation: orient,
            theme: th,
            sessionId: effectiveAuthSession,
            sandboxOverride: check.sandbox,
          });
        }
        const hasAvailableCredits =
          check.sandbox.signedIn &&
          check.sandbox.disconnectedReason !== "credits" &&
          check.sandbox.hasCredits !== false &&
          (check.sandbox.credits == null || check.sandbox.credits > 0);
        if (hasAvailableCredits) {
          showToast("Connecting Disposabl cloud simulator…");
          return handleConnectSandbox(req);
        }
        setSandboxModalOpen(true);
        return false;
      } catch {
        setSandboxModalOpen(true);
        return false;
      } finally {
        connectingLiveRef.current = false;
      }
    },
    [
      target,
      orderedAllTargets,
      getOrientation,
      theme,
      sessionId,
      data?.snapshot.targets,
      openLiveForScreen,
      loadState,
      handleConnectSandbox,
      showToast,
    ],
  );

  const handleAutoSignIn = useCallback(
    async (opts?: { solo?: boolean }) => {
      setSigningIn(true);
      showToast("Creating Canvas dev user…");
      try {
        const res = await api<{
          ok: boolean;
          session?: { email?: string | null };
        }>("/api/session/login", { method: "POST", body: JSON.stringify({}) });
        lastAutoSyncRef.current = {};
        await loadState();
        const nextSessions: SessionId[] = opts?.solo
          ? ["signed-in"]
          : normalizeSessions([...boardConfigRef.current.sessions, "signed-in"], ["signed-in"]);
        applyAndPersistBoardConfig({ sessions: nextSessions });
        showToast(
          res.session?.email ? `Signed in as ${res.session.email}` : "Signed in as Canvas dev user",
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed creating Canvas dev user");
      } finally {
        setSigningIn(false);
      }
    },
    [loadState, showToast, applyAndPersistBoardConfig],
  );

  const toggleSessionChip = useCallback(
    (sid: SessionId, solo = false) => {
      if (solo) {
        if (sid === "signed-in" && !signedInSessionInfo?.hasSession) {
          if (!signingIn) void handleAutoSignIn({ solo: true });
          return;
        }
        applyAndPersistBoardConfig({ sessions: [sid] });
        return;
      }
      const cur = boardConfigRef.current.sessions;
      if (cur.includes(sid)) {
        if (cur.length <= 1) return;
        applyAndPersistBoardConfig({ sessions: cur.filter((s) => s !== sid) });
        return;
      }
      if (sid === "signed-in" && !signedInSessionInfo?.hasSession) {
        if (!signingIn) void handleAutoSignIn({ solo: false });
        return;
      }
      applyAndPersistBoardConfig({ sessions: [...cur, sid] });
    },
    [signedInSessionInfo?.hasSession, signingIn, handleAutoSignIn, applyAndPersistBoardConfig],
  );

  const toggleThemeChip = useCallback(
    (th: Theme, solo = false) => {
      if (solo) {
        setPreferredUiTheme(th);
        applyAndPersistBoardConfig({ themes: [th] });
        return;
      }
      const cur = boardConfigRef.current.themes;
      if (cur.includes(th)) {
        if (cur.length <= 1) return;
        const next = cur.filter((t) => t !== th);
        if (next.length === 1) setPreferredUiTheme(next[0]!);
        applyAndPersistBoardConfig({ themes: next });
        return;
      }
      applyAndPersistBoardConfig({ themes: [...cur, th] });
    },
    [applyAndPersistBoardConfig],
  );

  const handleSaveState = useCallback(async () => {
    if (!liveCard || !saveStateName.trim() || savingState) return;
    const trimmedName = saveStateName.trim();
    const trimmedGroup = saveStateGroup.trim() || null;
    const isStreamingLive =
      liveCard.kind === "mobile-remote" && Boolean(liveCard.streamActive && !liveCard.streamFailed);
    setSavingState(true);
    try {
      await api("/api/states", {
        method: "POST",
        body: JSON.stringify({
          name: trimmedName,
          group: trimmedGroup,
          screenId: liveCard.screenId,
          route: liveCard.route,
          target: liveCard.target,
          theme: liveCard.theme,
          orientation: liveCard.orientation,
          sessionId: liveCard.authSessionId || "signed-out",
          captureLive: true,
          ...(liveCard.overrideFrameFile && !isStreamingLive
            ? { frameFile: liveCard.overrideFrameFile }
            : {}),
        }),
      });
      if (!boardConfigRef.current.showSavedStates) {
        applyAndPersistBoardConfig({ showSavedStates: true });
      }
      setSaveStateOpen(false);
      setSaveStateName("");
      setSaveStateGroup("");
      await loadState();
      showToast(`Saved state "${trimmedName}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed saving state");
    } finally {
      setSavingState(false);
    }
  }, [
    liveCard,
    saveStateName,
    saveStateGroup,
    savingState,
    applyAndPersistBoardConfig,
    loadState,
    showToast,
  ]);

  const handleUpdateSavedState = useCallback(async () => {
    if (!editSavedState || !editSavedName.trim() || updatingSavedState) return;
    const trimmedName = editSavedName.trim();
    const trimmedGroup = editSavedGroup.trim() || null;
    setUpdatingSavedState(true);
    try {
      await api(`/api/states/${encodeURIComponent(editSavedState.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ name: trimmedName, group: trimmedGroup }),
      });
      setEditSavedState(null);
      await loadState();
      showToast(`Updated state "${trimmedName}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed updating state");
    } finally {
      setUpdatingSavedState(false);
    }
  }, [editSavedState, editSavedName, editSavedGroup, updatingSavedState, loadState, showToast]);

  const handleDeleteSavedState = useCallback(
    async (st: SavedScreenState) => {
      try {
        await api(`/api/states/${encodeURIComponent(st.id)}`, { method: "DELETE" });
        await loadState();
        showToast(`Deleted state "${st.name}"`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed deleting state");
      }
    },
    [loadState, showToast],
  );

  const handleAddComment = useCallback(async () => {
    if (!composer || !draftBody.trim()) return;
    try {
      const hasInteractionState = Boolean(composer.liveInteractive || composer.savedStateName);
      await api("/api/comments", {
        method: "POST",
        body: JSON.stringify({
          screenId: composer.screen.id,
          route: composer.screen.route,
          sourceFile: composer.screen.sourceFile,
          sourceLocation: composer.sourceLocation,
          target: composer.target,
          theme: composer.theme,
          orientation: composer.orientation,
          sessionId: composer.sessionId,
          xPct: composer.xPct,
          yPct: composer.yPct,
          selector: composer.selector,
          label: composer.label,
          interactionState: hasInteractionState
            ? draftInteractionState.trim() || composer.savedStateName || "Live interactive state"
            : null,
          savedStateId: composer.savedStateId ?? null,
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
  }, [composer, draftBody, draftInteractionState, loadState, showToast]);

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

  const handleCopySingleComment = useCallback(
    async (commentId: string) => {
      try {
        const { prompt } = await api<{ prompt: string }>(
          `/api/comments/prompt?id=${encodeURIComponent(commentId)}`,
        );
        await navigator.clipboard.writeText(prompt);
        setCopiedCommentId(commentId);
        setTimeout(() => setCopiedCommentId((cur) => (cur === commentId ? null : cur)), 1800);
      } catch {
        showToast("Could not copy comment to clipboard");
      }
    },
    [showToast],
  );

  const handleJumpToComment = useCallback(
    (c: CommentItem) => {
      exitLiveCard();
      const tgtInfo = data?.snapshot.targets.find((t) => t.id === c.target);
      const wantSess: SessionId = c.sessionId === "signed-in" ? "signed-in" : "signed-out";
      const curCfg = boardConfigRef.current;
      const nextThemes = curCfg.themes.includes(c.theme)
        ? curCfg.themes
        : normalizeThemes([...curCfg.themes, c.theme], [c.theme]);
      const nextSessions = curCfg.sessions.includes(wantSess)
        ? curCfg.sessions
        : normalizeSessions([...curCfg.sessions, wantSess], [wantSess]);
      const validOrientation =
        c.orientation && (!tgtInfo || tgtInfo.orientations.includes(c.orientation))
          ? c.orientation
          : undefined;

      const nextTarget = tgtInfo
        ? tgtInfo.id
        : target === "all"
          ? orderedAllTargets[0]?.id || "web-desktop"
          : target;
      const matchingSaved = c.savedStateId
        ? savedStates.find((st) => st.id === c.savedStateId)
        : c.interactionState
          ? savedStates.find(
              (st) =>
                st.target === nextTarget &&
                st.screenId === c.screenId &&
                st.name === c.interactionState &&
                st.theme === c.theme &&
                st.sessionId === wantSess &&
                (!validOrientation || st.orientation === validOrientation),
            )
          : undefined;

      if (tgtInfo?.engine === "peach" && tgtInfo.locked) {
        const targetOrient = validOrientation || getOrientation(tgtInfo.id, tgtInfo.orientations);
        const targetScreens = screensForTarget(data?.snapshot.screens ?? [], tgtInfo);
        const hasCached =
          Boolean(matchingSaved) ||
          targetScreens.some((s) =>
            Boolean(s.variants[variantKey(tgtInfo.id, c.theme, targetOrient, wantSess)]),
          ) ||
          sectionHasCachedFrames(tgtInfo.id, targetOrient, targetScreens);
        if (!hasCached) {
          applyAndPersistBoardConfig({ themes: nextThemes });
          if (validOrientation) {
            setTargetOrientation(tgtInfo.id, validOrientation);
          }
          pendingLiveRequestRef.current = null;
          setPendingMobileTarget(tgtInfo.id);
          setSandboxModalOpen(true);
          return;
        }
      }
      const sameOrientation =
        !validOrientation || validOrientation === getOrientation(nextTarget, tgtInfo?.orientations);
      setTarget(nextTarget);
      if (validOrientation) {
        setTargetOrientation(nextTarget, validOrientation);
      }
      const groupToUncollapse = matchingSaved
        ? `${nextTarget}:saved:${matchingSaved.group?.trim() || "Saved states"}`
        : `${nextTarget}:state:${c.theme}:${wantSess}`;
      const nextCollapsed = curCfg.collapsedGroups.filter((g) => g !== groupToUncollapse);

      const patch: Partial<BoardConfig> = {};
      if (nextThemes.length !== curCfg.themes.length) patch.themes = nextThemes;
      if (nextSessions.length !== curCfg.sessions.length) patch.sessions = nextSessions;
      if (matchingSaved && !curCfg.showSavedStates) patch.showSavedStates = true;
      if (nextCollapsed.length !== curCfg.collapsedGroups.length) {
        patch.collapsedGroups = nextCollapsed;
      }
      if (Object.keys(patch).length > 0) {
        applyAndPersistBoardConfig(patch);
      }
      if (wantSess === "signed-in" && !signedInSessionInfo?.hasSession && !signingIn) {
        void handleAutoSignIn({ solo: false });
      }
      const desiredCardKey = matchingSaved
        ? `saved:${matchingSaved.id}`
        : stateCardKey(nextTarget, c.screenId, c.theme, wantSess);
      pendingFocusRef.current = {
        route: c.route,
        screenId: c.screenId,
        target: nextTarget,
        orientation: validOrientation,
        cardKey: desiredCardKey,
      };
      if (nextTarget === target && sameOrientation && Object.keys(patch).length === 0) {
        if (
          focusScreen(c.route, undefined, nextTarget, desiredCardKey) ||
          focusScreen(c.screenId, undefined, nextTarget, desiredCardKey)
        ) {
          pendingFocusRef.current = null;
        }
      }
    },
    [
      exitLiveCard,
      data,
      target,
      orderedAllTargets,
      getOrientation,
      setTargetOrientation,
      sectionHasCachedFrames,
      savedStates,
      applyAndPersistBoardConfig,
      signedInSessionInfo,
      signingIn,
      handleAutoSignIn,
      focusScreen,
    ],
  );

  // Full Agent ↔ User browser bridge
  useEffect(() => {
    const resolvedTarget = target === "all" ? orderedAllTargets[0]?.id || "web-desktop" : target;
    const resolvedOrient = getOrientation(resolvedTarget);
    const resolvedSession = sessionId;
    (window as unknown as Record<string, unknown>).__disposablCanvas = {
      getState: () => loadState(),
      getComments: (openOnly = false) => api(`/api/comments${openOnly ? "?open=1" : ""}`),
      getPrompt: () => api<{ prompt: string }>("/api/comments/prompt").then((r) => r.prompt),
      addComment: (c: Record<string, unknown>) =>
        api("/api/comments", {
          method: "POST",
          body: JSON.stringify({
            author: "agent",
            target: resolvedTarget,
            theme,
            orientation: resolvedOrient,
            sessionId: resolvedSession,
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
      refresh: (fresh = true) => triggerSync({ fresh, background: false }),
      setBoardConfig: (patch: Partial<BoardConfig>) => applyAndPersistBoardConfig(patch),
      interact: (opts: Record<string, unknown>) =>
        api("/api/interact", {
          method: "POST",
          body: JSON.stringify({
            target: resolvedTarget,
            theme,
            orientation: resolvedOrient,
            sessionId: resolvedSession,
            ...opts,
          }),
        }),
      focusScreen: (routeOrId: string) => focusScreen(routeOrId),
      openLive: async (routeOrId: string) => {
        const match = (data?.snapshot.screens ?? []).find(
          (s) => s.route === routeOrId || s.id === routeOrId,
        );
        if (!match) return false;
        focusScreen(match.route, undefined, resolvedTarget);
        const key = variantKey(resolvedTarget, theme, resolvedOrient, resolvedSession);
        return openLiveForScreen(match, match.variants[key] ?? null, {
          target: resolvedTarget,
          orientation: resolvedOrient,
          theme,
          sessionId: resolvedSession,
        });
      },
      exitLive: () => exitLiveCard(),
      getNodes: async (routeOrId: string) => {
        const match = (data?.snapshot.screens ?? []).find(
          (s) => s.route === routeOrId || s.id === routeOrId,
        );
        if (!match) return [];
        const key = variantKey(resolvedTarget, theme, resolvedOrient, resolvedSession);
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
        if (v.theme) {
          setPreferredUiTheme(v.theme);
          applyAndPersistBoardConfig({ themes: [v.theme] });
        }
        if (v.orientation && (v.target ?? target) !== "all") {
          setTargetOrientation(v.target ?? target, v.orientation);
        }
        if (v.sessionId === "signed-out" || v.sessionId === "signed-in") {
          applyAndPersistBoardConfig({ sessions: [v.sessionId] });
        }
        if (v.tool) setTool(v.tool);
        if (v.live === false) exitLiveCard();
        if (v.route) {
          const nextTgt = v.target && v.target !== "all" ? v.target : resolvedTarget;
          focusScreen(v.route, undefined, nextTgt);
          if (v.live === true) {
            const match = (data?.snapshot.screens ?? []).find(
              (s) => s.route === v.route || s.id === v.route,
            );
            if (match) {
              const nextOrient = v.orientation ?? getOrientation(nextTgt);
              const nextTheme = v.theme ?? theme;
              const nextSess = v.sessionId ?? resolvedSession;
              const key = variantKey(nextTgt, nextTheme, nextOrient, nextSess);
              void openLiveForScreen(match, match.variants[key] ?? null, {
                target: nextTgt,
                orientation: nextOrient,
                theme: nextTheme,
                sessionId: nextSess,
              });
            }
          }
        }
      },
    };
  }, [
    loadState,
    triggerSync,
    applyAndPersistBoardConfig,
    focusScreen,
    openLiveForScreen,
    exitLiveCard,
    data,
    target,
    orderedAllTargets,
    theme,
    getOrientation,
    setTargetOrientation,
    sessionId,
  ]);

  const openComments = useMemo(
    () => (data?.comments ?? []).filter((c) => c.status !== "resolved"),
    [data],
  );
  const jumpItems = useMemo(() => {
    const q = jumpQuery.trim().toLowerCase();
    const activeThemeSet = new Set(activeThemes);
    const activeSessionSet = new Set(activeSessions);
    const out: {
      key: string;
      screen: ScreenInfo;
      targetId: string;
      targetLabel: string;
      openCount: number;
    }[] = [];
    for (const sec of boardSections) {
      for (const s of sec.screens) {
        const openCount = openComments.filter(
          (c) =>
            c.screenId === s.id &&
            c.target === sec.targetInfo.id &&
            activeThemeSet.has(c.theme) &&
            c.orientation === sec.orientation &&
            activeSessionSet.has(c.sessionId as SessionId),
        ).length;
        if (
          !q ||
          s.route.toLowerCase().includes(q) ||
          s.label.toLowerCase().includes(q) ||
          sec.targetInfo.label.toLowerCase().includes(q) ||
          sec.targetInfo.shortLabel.toLowerCase().includes(q)
        ) {
          out.push({
            key: `${sec.targetInfo.id}:${s.id}`,
            screen: s,
            targetId: sec.targetInfo.id,
            targetLabel: sec.targetInfo.shortLabel,
            openCount,
          });
        }
      }
    }
    return out;
  }, [boardSections, jumpQuery, openComments, activeThemes, activeSessions]);

  useEffect(() => {
    setJumpIndex((idx) => (jumpItems.length === 0 ? 0 : Math.min(idx, jumpItems.length - 1)));
  }, [jumpItems.length]);

  useEffect(() => {
    if (!jumpOpen) return;
    jumpListItemRefs.current[jumpIndex]?.scrollIntoView({ block: "nearest" });
  }, [jumpOpen, jumpIndex]);

  const handleSelectJumpItem = useCallback(
    (item: { screen: ScreenInfo; targetId: string }) => {
      setJumpOpen(false);
      setJumpQuery("");
      focusScreen(item.screen.route, undefined, item.targetId);
    },
    [focusScreen],
  );
  const sb = data?.sandbox;
  const isRedSandbox = Boolean(sb && !sb.mobileUnlocked && sb.disconnectedReason);
  const syncingTargetsSet = useMemo(
    () => new Set(data?.syncingTargets ?? []),
    [data?.syncingTargets],
  );
  const scrollableScreenKeys = useMemo(() => {
    const keys: string[] = [];
    for (const sec of boardSections) {
      for (const st of activeStates) {
        const vk = variantKey(sec.targetInfo.id, st.theme, sec.orientation, st.sessionId);
        for (const s of sec.screens) {
          if (s.variants[vk]?.scrollable) {
            keys.push(stateCardKey(sec.targetInfo.id, s.id, st.theme, st.sessionId));
          }
        }
      }
      for (const savedSt of visibleSavedStates) {
        if (
          savedSt.target === sec.targetInfo.id &&
          savedSt.orientation === sec.orientation &&
          savedSt.scrollable
        ) {
          keys.push(`saved:${savedSt.id}`);
        }
      }
    }
    return keys;
  }, [boardSections, activeStates, visibleSavedStates]);
  const anyExpanded = scrollableScreenKeys.some((id) => Boolean(expandedScreens[id]));
  const toggleExpandAll = useCallback(() => {
    if (anyExpanded) {
      setExpandedScreens({});
    } else {
      const next: Record<string, boolean> = {};
      for (const id of scrollableScreenKeys) next[id] = true;
      setExpandedScreens(next);
    }
  }, [anyExpanded, scrollableScreenKeys]);

  const findHitNodeByFile = (
    nodesFile: string | null | undefined,
    px: number,
    py: number,
  ): DomNode | null => {
    const nodes = nodesFile ? nodesCache[nodesFile] || [] : [];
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

  const toggleCompactTheme = () => {
    const nextTheme: Theme = theme === "dark" ? "light" : "dark";
    setPreferredUiTheme(nextTheme);
    applyAndPersistBoardConfig({ themes: [nextTheme] });
  };

  const renderBuiltInCard = (
    secTarget: TargetInfo,
    secOrient: string,
    secSyncing: boolean,
    isSectionLocked: boolean,
    screen: ScreenInfo,
    state: ActiveBoardState,
    opts: { showScreenHeader: boolean; showStateChip: boolean; isPrimaryForScreen: boolean },
  ) => {
    const screenKey = `${secTarget.id}:${screen.id}`;
    const cardKey = stateCardKey(secTarget.id, screen.id, state.theme, state.sessionId);
    const vk = variantKey(secTarget.id, state.theme, secOrient, state.sessionId);
    const frameCacheKey = `${data?.snapshot.appId || ""}:${screenKey}:${vk}`;
    const frame = screen.variants[vk];
    if (frame) {
      lastFramesRef.current[frameCacheKey] = frame;
    }
    const staleFrame = !frame && secSyncing ? lastFramesRef.current[frameCacheKey] : undefined;
    const displayFrame = frame ?? staleFrame;
    const canLive = targetSupportsLive(secTarget);
    const savedForCard = savedStates.filter(
      (st) =>
        st.target === secTarget.id &&
        st.orientation === secOrient &&
        st.screenId === screen.id &&
        st.theme === state.theme &&
        st.sessionId === state.sessionId,
    );
    const savedIdsForCard = new Set(savedForCard.map((st) => st.id));
    const savedNamesForCard = new Set(savedForCard.map((st) => st.name));
    const cardComments = (data?.comments ?? []).filter(
      (c) =>
        c.screenId === screen.id &&
        c.target === secTarget.id &&
        c.theme === state.theme &&
        c.orientation === secOrient &&
        c.sessionId === state.sessionId &&
        c.status !== "resolved" &&
        (!c.savedStateId || !savedIdsForCard.has(c.savedStateId)) &&
        (!c.interactionState || c.savedStateId || !savedNamesForCard.has(c.interactionState)),
    );
    const isLive = liveCard?.cardKey === cardKey;
    const isMobileRemoteLive = isLive && liveCard?.kind === "mobile-remote";
    const isStreamingLive = Boolean(
      isMobileRemoteLive && liveCard?.streamActive && !liveCard?.streamFailed,
    );
    const defaults = defaultCardDimensions(secTarget.id, secOrient);
    const w = isLive && liveCard ? liveCard.width : displayFrame?.viewportWidth || defaults.w;
    const viewportH = displayFrame?.viewportHeight || defaults.h;
    const fullH = displayFrame?.contentHeight || viewportH;
    const canExpand = Boolean(displayFrame?.scrollable && fullH > viewportH);
    const isExpanded = canExpand && Boolean(expandedScreens[cardKey]);
    const h = isLive && liveCard ? liveCard.height : isExpanded ? fullH : viewportH;
    const hovered = hoverNode?.cardKey === cardKey ? hoverNode.node : null;
    const activeRuntimeError =
      (isMobileRemoteLive
        ? (liveCard?.overrideRuntimeError ?? frame?.runtimeError)
        : frame?.runtimeError) || null;
    const activeFrameFile =
      (isMobileRemoteLive ? (liveCard?.overrideFrameFile ?? frame?.frameFile) : frame?.frameFile) ||
      null;
    const targetError = data?.targetErrors?.[secTarget.id] || null;
    const needsSignIn = state.sessionId === "signed-in" && !signedInSessionInfo?.hasSession;

    return (
      <div
        key={cardKey}
        data-screen-route={screen.route}
        data-screen-target={secTarget.id}
        data-screen-state={state.key}
        ref={(el) => {
          screenCardRefs.current[cardKey] = el;
          if (opts.isPrimaryForScreen) {
            screenCardRefs.current[screenKey] = el;
          }
        }}
        className="flex shrink-0 flex-col gap-2"
      >
        <div className="flex min-h-6 items-center justify-between gap-3 px-1 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            {opts.showScreenHeader ? (
              <>
                <span className="truncate font-semibold text-foreground">{screen.label}</span>
                <span className="truncate font-mono text-muted-foreground">{screen.route}</span>
              </>
            ) : opts.showStateChip ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-secondary/75 px-2 py-0.5 text-[11px] font-medium text-foreground">
                {activeThemes.length > 1 ? (
                  <ThemeIcon theme={state.theme} />
                ) : (
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      state.sessionId === "signed-in" ? "bg-emerald-500" : "bg-muted-foreground/60",
                    )}
                  />
                )}
                <span>{state.label}</span>
              </span>
            ) : null}
            {isLive && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Live
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isLive ? (
              <>
                {isMobileRemoteLive && (
                  <form
                    data-card-interactive="1"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    className="flex items-center gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const txt = mobileInputText;
                      if (!txt.trim()) return;
                      setMobileInputText("");
                      void sendMobileSteps([
                        { action: "type", text: txt },
                        { action: "key", key: "return" },
                      ]);
                    }}
                  >
                    <Input
                      value={mobileInputText}
                      onValueChange={setMobileInputText}
                      placeholder="Type into simulator…"
                      className="h-6 w-36 px-2 text-[11px]"
                    />
                    <Button
                      size="sm"
                      type="submit"
                      variant="secondary"
                      disabled={(!isStreamingLive && mobileBusy) || !mobileInputText.trim()}
                      className="h-6 px-2 text-[11px]"
                    >
                      Send
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      disabled={!isStreamingLive && mobileBusy}
                      data-tip="Backspace key"
                      className="h-6 px-1.5 text-[11px]"
                      onClick={() => void sendMobileSteps([{ action: "key", key: "delete" }])}
                    >
                      ⌫
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      disabled={mobileBusy}
                      data-tip="Refresh live frame"
                      className="h-6 px-1.5 text-[11px]"
                      onClick={() => void sendMobileSteps([])}
                    >
                      {mobileBusy ? <Spinner size="sm" /> : "↻"}
                    </Button>
                  </form>
                )}
                <Button
                  size="sm"
                  variant={tool === "browse" ? "default" : "ghost"}
                  data-card-interactive="1"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="relative h-6 min-w-11 px-2 text-[11px] before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
                  onClick={() => setTool("browse")}
                >
                  Interact
                </Button>
                <Button
                  size="sm"
                  variant={tool === "comment" ? "default" : "ghost"}
                  data-card-interactive="1"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  data-tip="Pin a comment on this live state without closing open dropdowns or modals"
                  className="relative h-6 min-w-11 px-2 text-[11px] before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
                  onClick={() => setTool("comment")}
                >
                  Comment
                </Button>
                {(liveCard?.kind === "mobile-remote" || liveCard?.liveKind === "peach") && (
                  <Button
                    size="sm"
                    variant="outline"
                    data-card-interactive="1"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    data-tip="Save this interactive simulator state as a snapshot card on the board"
                    className="relative h-6 gap-1 px-2 text-[11px] before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
                    onClick={() => {
                      setSaveStateName("");
                      setSaveStateGroup("");
                      setSaveStateOpen(true);
                    }}
                  >
                    <BookmarkIcon size={11} />
                    Save state
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  data-card-interactive="1"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="relative h-6 px-2 text-[11px] before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
                  onClick={exitLiveCard}
                >
                  Exit live
                </Button>
              </>
            ) : (
              <>
                {frame && canLive && (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-card-interactive="1"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    data-tip={
                      isSectionLocked
                        ? `Connect Disposabl cloud simulator to open ${screen.label} live`
                        : `Open ${screen.label} live`
                    }
                    className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      void handleRequestLiveForScreen(screen, frame, {
                        target: secTarget.id,
                        orientation: secOrient,
                        theme: state.theme,
                        sessionId: state.sessionId,
                      })
                    }
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        isSectionLocked ? "bg-amber-400" : "bg-emerald-500",
                      )}
                    />
                    Live
                  </Button>
                )}
                {canExpand && (
                  <Button
                    size="sm"
                    variant={isExpanded ? "secondary" : "ghost"}
                    data-card-interactive="1"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    aria-label={isExpanded ? "Collapse page" : "Expand full page"}
                    data-tip={isExpanded ? "Collapse to viewport" : "Expand full page"}
                    className="relative h-7 w-7 p-0 before:absolute before:-inset-2.5 before:content-['']"
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedScreens((prev) => ({
                        ...prev,
                        [cardKey]: !prev[cardKey],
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
            displayFrame?.hasDeviceFrame
              ? "rounded-[36px] border-0 bg-transparent shadow-none"
              : "rounded-2xl",
            !isLive &&
              tool === "browse" &&
              canLive &&
              (!isSectionLocked || Boolean(displayFrame)) &&
              "cursor-pointer",
            isLive && tool === "comment" && "ring-2 ring-primary/60",
          )}
          onPointerDown={(e) => {
            if (
              tool !== "browse" ||
              isLive ||
              (isSectionLocked && !displayFrame) ||
              !canLive ||
              e.button !== 0 ||
              pointersRef.current.size > 0 ||
              (e.target as HTMLElement).closest("[data-card-interactive]")
            ) {
              cardClickRef.current = null;
              return;
            }
            cardClickRef.current = {
              cardKey,
              x: e.clientX,
              y: e.clientY,
              pointerId: e.pointerId,
            };
          }}
          onPointerUp={(e) => {
            const start = cardClickRef.current;
            cardClickRef.current = null;
            if (
              !start ||
              start.cardKey !== cardKey ||
              start.pointerId !== e.pointerId ||
              tool !== "browse" ||
              isLive ||
              (isSectionLocked && !displayFrame) ||
              !canLive ||
              e.button !== 0 ||
              pointersRef.current.size > 1 ||
              (e.target as HTMLElement).closest("[data-card-interactive]")
            ) {
              return;
            }
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) {
              void handleRequestLiveForScreen(screen, frame ?? null, {
                target: secTarget.id,
                orientation: secOrient,
                theme: state.theme,
                sessionId: state.sessionId,
              });
            }
          }}
          onPointerCancel={() => {
            cardClickRef.current = null;
          }}
          onMouseMove={(e) => {
            if (tool !== "comment" || !frame || isLive) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const px = (e.clientX - rect.left) / zoom;
            const py = (e.clientY - rect.top) / zoom;
            const hit = findHitNodeByFile(frame.nodesFile, px, py);
            setHoverNode(hit ? { cardKey, node: hit } : null);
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
            const hit = findHitNodeByFile(frame.nodesFile, px, py);
            setComposer({
              screen,
              target: secTarget.id,
              theme: state.theme,
              orientation: secOrient,
              sessionId: state.sessionId,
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
              {isMobileRemoteLive ? (
                <div
                  data-card-interactive="1"
                  className={cn(
                    "relative h-full w-full bg-background",
                    tool === "comment" ? "cursor-crosshair" : "cursor-pointer",
                  )}
                  onPointerDown={(e) => {
                    if (tool === "comment" || (!isStreamingLive && mobileBusy) || e.button !== 0)
                      return;
                    e.stopPropagation();
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      /* synthetic pointer event */
                    }
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                    mobilePointerRef.current = {
                      x: e.clientX,
                      y: e.clientY,
                      ptX: Math.round(relX * (liveCard.devicePtW || w)),
                      ptY: Math.round(relY * (liveCard.devicePtH || h)),
                    };
                  }}
                  onPointerCancel={() => {
                    mobilePointerRef.current = null;
                  }}
                  onLostPointerCapture={() => {
                    mobilePointerRef.current = null;
                  }}
                  onPointerUp={(e) => {
                    if (
                      tool === "comment" ||
                      !mobilePointerRef.current ||
                      (!isStreamingLive && mobileBusy) ||
                      e.button !== 0
                    )
                      return;
                    e.stopPropagation();
                    try {
                      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                        e.currentTarget.releasePointerCapture(e.pointerId);
                      }
                    } catch {
                      /* ignore */
                    }
                    const start = mobilePointerRef.current;
                    mobilePointerRef.current = null;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                    const endPtX = Math.round(relX * (liveCard.devicePtW || w));
                    const endPtY = Math.round(relY * (liveCard.devicePtH || h));
                    const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
                    if (dist >= 18) {
                      void sendMobileSteps([
                        {
                          action: "swipe",
                          x1: start.ptX,
                          y1: start.ptY,
                          x2: endPtX,
                          y2: endPtY,
                        },
                      ]);
                    } else {
                      setTapRipple({
                        x: relX * w,
                        y: relY * h,
                        key: Date.now(),
                      });
                      void sendMobileSteps([{ action: "tap", x: endPtX, y: endPtY }]);
                    }
                  }}
                >
                  {activeFrameFile ? (
                    <img
                      src={`/api/objects/${encodeURIComponent(activeFrameFile)}`}
                      alt={`${screen.label} (live)`}
                      draggable={false}
                      className="block h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                      <Spinner />
                    </div>
                  )}
                  {liveCard.streamUrl && !liveCard.streamFailed && (
                    <img
                      src={liveCard.streamUrl}
                      alt={`${screen.label} (live stream)`}
                      draggable={false}
                      onLoad={() => {
                        const sid = liveCard.sessionId;
                        setLiveCard((prev) =>
                          prev && prev.sessionId === sid && !prev.streamActive
                            ? { ...prev, streamActive: true }
                            : prev,
                        );
                      }}
                      onError={() => {
                        const sid = liveCard.sessionId;
                        const fallbackOpts = {
                          sessionId: sid,
                          authSessionId: liveCard.authSessionId,
                          route: liveCard.route,
                          target: liveCard.target,
                          theme: liveCard.theme,
                          orientation: liveCard.orientation,
                        };
                        setLiveCard((prev) => {
                          if (!prev || prev.sessionId !== sid || prev.streamFailed) {
                            return prev;
                          }
                          return { ...prev, streamActive: false, streamFailed: true };
                        });
                        void fallbackNavigateMobile(fallbackOpts);
                      }}
                      className={cn(
                        "pointer-events-none absolute inset-0 z-10 block h-full w-full object-contain transition-opacity duration-150",
                        liveCard.streamActive ? "opacity-100" : "opacity-0",
                      )}
                    />
                  )}
                  {tapRipple && (
                    <span
                      key={tapRipple.key}
                      style={{ left: tapRipple.x, top: tapRipple.y }}
                      className="mobile-tap-ripple pointer-events-none absolute z-20 h-9 w-9 rounded-full border-2 border-primary bg-primary/25"
                    />
                  )}
                  {!isStreamingLive && mobileBusy && (
                    <div className="pointer-events-none absolute top-3 right-3 z-20 flex items-center gap-1.5 rounded-full border border-border bg-card/90 px-2.5 py-1 text-[10px] font-medium text-foreground shadow">
                      <Spinner size="sm" />
                      Updating…
                    </div>
                  )}
                </div>
              ) : liveCard.url ? (
                <iframe
                  key={`${liveCard.sessionId}:${liveCard.liveKind || "iframe"}`}
                  ref={liveIframeRef}
                  src={liveCard.url}
                  allow={liveCard.liveKind === "peach" ? "cross-origin-isolated" : undefined}
                  {...(liveCard.liveKind !== "peach" &&
                  isCoepIsolated &&
                  SUPPORTS_CREDENTIALLESS_IFRAME
                    ? ({ credentialless: true } as Record<string, unknown>)
                    : {})}
                  style={{ width: liveCard.width, height: liveCard.height }}
                  className={cn(
                    "h-full w-full border-0 bg-background",
                    tool === "comment" && "pointer-events-none",
                  )}
                />
              ) : null}
              {tool === "comment" && (
                <div
                  role="button"
                  tabIndex={0}
                  data-card-interactive="1"
                  aria-label={`Comment overlay for live ${screen.label}`}
                  className="absolute inset-0 z-20 cursor-crosshair bg-transparent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                  onMouseDown={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" && e.key !== " ") return;
                    e.preventDefault();
                    e.stopPropagation();
                    setComposer({
                      screen,
                      target: secTarget.id,
                      theme: state.theme,
                      orientation: secOrient,
                      sessionId: state.sessionId,
                      xPct: 0.5,
                      yPct: Math.max(0, Math.min(1, viewportH / (2 * fullH))),
                      selector: null,
                      label: null,
                      sourceLocation: screen.sourceFile ?? null,
                      liveInteractive: true,
                    });
                    setDraftBody("");
                    setDraftInteractionState("");
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const px = (e.clientX - rect.left) / zoom;
                    const py = (e.clientY - rect.top) / zoom;
                    const xPct = Math.max(0, Math.min(1, px / w));
                    const yPct = Math.max(0, Math.min(1, py / fullH));
                    setComposer({
                      screen,
                      target: secTarget.id,
                      theme: state.theme,
                      orientation: secOrient,
                      sessionId: state.sessionId,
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
          ) : displayFrame ? (
            <img
              key={displayFrame.frameFile}
              src={`/api/objects/${encodeURIComponent(displayFrame.frameFile)}`}
              alt={screen.label}
              draggable={false}
              decoding="async"
              className={cn(
                secTarget.engine !== "web" ? "block h-full w-full object-contain" : "block w-full",
                !frame && staleFrame && "opacity-80 transition-opacity",
              )}
            />
          ) : (
            <div className="flex h-full min-h-[360px] flex-col items-center justify-center gap-2.5 bg-muted/25 p-6 text-center text-sm text-muted-foreground">
              {isSectionLocked ? (
                <>
                  <PlatformIcon id={secTarget.id} />
                  <span className="font-medium text-foreground">
                    {secTarget.label} simulator not connected
                  </span>
                  <span className="max-w-xs text-xs text-muted-foreground">
                    Connect your Disposabl mobile sandbox to render live iPhone, iPhone Duo, and
                    Android screens alongside your dev server.
                  </span>
                  <Button
                    size="sm"
                    data-card-interactive="1"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() =>
                      void handleRequestLiveForScreen(screen, null, {
                        target: secTarget.id,
                        orientation: secOrient,
                        theme: state.theme,
                        sessionId: state.sessionId,
                      })
                    }
                    className="mt-1"
                  >
                    Connect Mobile Sandbox
                  </Button>
                </>
              ) : needsSignIn ? (
                <>
                  <PlatformIcon id={secTarget.id} />
                  <span className="font-medium text-foreground">Signed-in session required</span>
                  <span className="max-w-xs text-xs text-muted-foreground">
                    Create a Canvas dev user to capture signed-in screens for {secTarget.label}.
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={signingIn}
                    data-card-interactive="1"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => void handleAutoSignIn({ solo: false })}
                    className="mt-1"
                  >
                    {signingIn ? "Signing in…" : "Sign in & Capture"}
                  </Button>
                </>
              ) : targetError && !secSyncing ? (
                <>
                  <span className="text-destructive">
                    <AlertCircleIcon size={20} />
                  </span>
                  <span className="font-medium text-foreground">
                    {secTarget.label} capture failed
                  </span>
                  <p className="m-0 max-w-xs line-clamp-4 font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">
                    {targetError}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    data-card-interactive="1"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      delete lastAutoSyncRef.current[secTarget.id];
                      void triggerSync({
                        fresh: true,
                        targetOverride: secTarget.id,
                        orientOverride: secOrient,
                        themesOverride: [state.theme],
                        sessionsOverride: [state.sessionId],
                      });
                    }}
                    className="mt-1"
                  >
                    Retry
                  </Button>
                </>
              ) : (
                <>
                  <span className="opacity-45">
                    <PlatformIcon id={secTarget.id} />
                  </span>
                  <span className="text-xs text-muted-foreground/80">
                    {secSyncing ? "Waiting for capture…" : "Not captured yet"}
                  </span>
                </>
              )}
            </div>
          )}

          {/* Collapsed scrollable fold indicator */}
          {canExpand && !isExpanded && !isLive && tool !== "comment" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex h-20 items-end justify-center bg-gradient-to-t from-background/85 via-background/30 to-transparent pb-3">
              <Button
                size="sm"
                variant="outline"
                data-card-interactive="1"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedScreens((prev) => ({
                    ...prev,
                    [cardKey]: true,
                  }));
                }}
                className="pointer-events-auto min-h-11 gap-1.5 rounded-full bg-card/95 px-4 text-xs shadow-md backdrop-blur-md"
              >
                <ExpandCollapseIcon expanded={false} size={13} />
                Expand full page
              </Button>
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
                data-card-interactive="1"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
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
        {activeRuntimeError && (
          <div
            style={{ maxWidth: w }}
            className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive"
          >
            <div className="font-semibold">Native runtime error on {secTarget.label}</div>
            <p className="m-0 mt-0.5 line-clamp-3 font-mono whitespace-pre-wrap opacity-90">
              {activeRuntimeError}
            </p>
          </div>
        )}
      </div>
    );
  };

  const renderSavedStateCard = (
    secTarget: TargetInfo,
    savedSt: SavedScreenState,
    screenObj: ScreenInfo | undefined,
    opts: { mode: BoardLayoutMode },
  ) => {
    const savedCardKey = `saved:${savedSt.id}`;
    const defaults = defaultCardDimensions(secTarget.id, savedSt.orientation);
    const w = savedSt.viewportWidth || defaults.w;
    const viewportH = savedSt.viewportHeight || defaults.h;
    const fullH = savedSt.contentHeight || viewportH;
    const canExpand = Boolean(savedSt.scrollable && fullH > viewportH);
    const isExpanded = canExpand && Boolean(expandedScreens[savedCardKey]);
    const h = isExpanded ? fullH : viewportH;
    const hovered = hoverNode?.cardKey === savedCardKey ? hoverNode.node : null;
    const resolvedScreen: ScreenInfo = screenObj ?? {
      id: savedSt.screenId,
      label: savedSt.route === "/" ? "Home" : savedSt.route,
      route: savedSt.route,
      sourceFile: null,
      variants: {},
    };
    const cardComments = (data?.comments ?? []).filter((c) => {
      if (c.status === "resolved") return false;
      if (c.savedStateId) return c.savedStateId === savedSt.id;
      return (
        c.screenId === savedSt.screenId &&
        c.target === savedSt.target &&
        c.theme === savedSt.theme &&
        c.orientation === savedSt.orientation &&
        c.sessionId === savedSt.sessionId &&
        c.interactionState === savedSt.name
      );
    });
    const metaLabel = `${savedSt.theme === "dark" ? "Dark" : "Light"} · ${
      savedSt.sessionId === "signed-in" ? "Signed in" : "Signed out"
    }`;

    return (
      <div
        key={savedCardKey}
        data-saved-state-id={savedSt.id}
        data-screen-route={savedSt.route}
        data-screen-target={secTarget.id}
        ref={(el) => {
          screenCardRefs.current[savedCardKey] = el;
        }}
        className="group/saved flex shrink-0 flex-col gap-2"
      >
        <div className="flex min-h-6 items-center justify-between gap-2 px-1 text-xs">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-foreground">
              <BookmarkIcon size={11} />
              <span className="max-w-[200px] truncate">{savedSt.name}</span>
            </span>
            {opts.mode === "stacked" && savedSt.group ? (
              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                {savedSt.group}
              </Badge>
            ) : null}
            {opts.mode === "grouped" ? (
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {savedSt.route}
              </span>
            ) : null}
            <span className="shrink-0 text-[10px] text-muted-foreground">{metaLabel}</span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover/saved:opacity-100 focus-within:opacity-100">
            <Button
              size="sm"
              variant="ghost"
              data-card-interactive="1"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              aria-label={`Edit saved state ${savedSt.name}`}
              data-tip="Rename or move group"
              className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => {
                setEditSavedState(savedSt);
                setEditSavedName(savedSt.name);
                setEditSavedGroup(savedSt.group || "");
              }}
            >
              <PencilIcon size={12} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-card-interactive="1"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              aria-label={`Delete saved state ${savedSt.name}`}
              data-tip="Delete saved state"
              className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
              onClick={() => void handleDeleteSavedState(savedSt)}
            >
              <TrashIcon size={12} />
            </Button>
            {canExpand && (
              <Button
                size="sm"
                variant={isExpanded ? "secondary" : "ghost"}
                data-card-interactive="1"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                aria-label={isExpanded ? "Collapse page" : "Expand full page"}
                data-tip={isExpanded ? "Collapse to viewport" : "Expand full page"}
                className="relative h-7 w-7 p-0 before:absolute before:-inset-2.5 before:content-['']"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedScreens((prev) => ({
                    ...prev,
                    [savedCardKey]: !prev[savedCardKey],
                  }));
                }}
              >
                <ExpandCollapseIcon expanded={isExpanded} size={13} />
              </Button>
            )}
          </div>
        </div>

        <div
          style={{ width: w, height: h }}
          className={cn(
            "relative overflow-hidden rounded-2xl border border-primary/30 bg-card shadow-2xl",
            tool === "comment" && "cursor-crosshair",
          )}
          onMouseMove={(e) => {
            if (tool !== "comment") return;
            const rect = e.currentTarget.getBoundingClientRect();
            const px = (e.clientX - rect.left) / zoom;
            const py = (e.clientY - rect.top) / zoom;
            const hit = findHitNodeByFile(savedSt.nodesFile, px, py);
            setHoverNode(hit ? { cardKey: savedCardKey, node: hit } : null);
          }}
          onMouseLeave={() => setHoverNode(null)}
          onClick={(e) => {
            if (tool !== "comment") return;
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            const px = (e.clientX - rect.left) / zoom;
            const py = (e.clientY - rect.top) / zoom;
            const xPct = Math.max(0, Math.min(1, px / w));
            const yPct = Math.max(0, Math.min(1, py / fullH));
            const hit = findHitNodeByFile(savedSt.nodesFile, px, py);
            setComposer({
              screen: resolvedScreen,
              target: savedSt.target,
              theme: savedSt.theme,
              orientation: savedSt.orientation,
              sessionId: savedSt.sessionId,
              xPct,
              yPct,
              selector: hit?.selector ?? null,
              label: hit?.label ?? null,
              sourceLocation: hit?.source ?? resolvedScreen.sourceFile ?? null,
              savedStateId: savedSt.id,
              savedStateName: savedSt.name,
            });
            setDraftBody("");
            setDraftInteractionState(savedSt.name);
          }}
        >
          <img
            src={`/api/objects/${encodeURIComponent(savedSt.frameFile)}`}
            alt={`${resolvedScreen.label} — ${savedSt.name}`}
            draggable={false}
            decoding="async"
            className={
              secTarget.engine !== "web" ? "block h-full w-full object-contain" : "block w-full"
            }
          />

          {canExpand && !isExpanded && tool !== "comment" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex h-20 items-end justify-center bg-gradient-to-t from-background/85 via-background/30 to-transparent pb-3">
              <Button
                size="sm"
                variant="outline"
                data-card-interactive="1"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedScreens((prev) => ({
                    ...prev,
                    [savedCardKey]: true,
                  }));
                }}
                className="pointer-events-auto min-h-11 gap-1.5 rounded-full bg-card/95 px-4 text-xs shadow-md backdrop-blur-md"
              >
                <ExpandCollapseIcon expanded={false} size={13} />
                Expand full page
              </Button>
            </div>
          )}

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

          {cardComments.map((c, idx) => (
            <button
              key={c.id}
              type="button"
              data-card-interactive="1"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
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
  };

  return (
    <div className="relative h-dvh w-screen overflow-hidden bg-background text-foreground select-none">
      {/* Compact Mobile Top Bar (< lg) — single slim 44px row, never wraps over the canvas */}
      <header
        ref={compactHeaderRef}
        className="fixed inset-x-2 top-2 z-40 flex h-11 items-center justify-between gap-1.5 rounded-xl border border-border bg-card/95 px-2 shadow-md backdrop-blur-md lg:hidden"
      >
        <div className="relative flex min-w-0 items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={mobileMenuOpen}
            aria-label="Choose platform"
            onClick={() => setMobileMenuOpen((o) => !o)}
            className="h-8 max-w-[190px] gap-1.5 px-2 text-xs font-medium"
          >
            <PlatformIcon id={target === "all" ? "all" : activeTargetInfo?.id || target} />
            <span className="truncate">
              {target === "all" ? "All screens" : activeTargetInfo?.shortLabel || target}
            </span>
            {activeTargetInfo?.engine === "peach" && (
              <span
                className={cn(
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  !activeTargetInfo.locked
                    ? "bg-emerald-500"
                    : isRedSandbox
                      ? "bg-destructive"
                      : sb?.sandboxRunning
                        ? "bg-amber-400"
                        : "bg-muted-foreground/45",
                )}
              />
            )}
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0 opacity-60"
            >
              <path d="M4 6.5 8 10.5l4-4" />
            </svg>
          </Button>
          {activeTargetInfo && activeTargetInfo.orientations.length > 1 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const list = activeTargetInfo.orientations;
                const idx = list.indexOf(orientation);
                setTargetOrientation(activeTargetInfo.id, list[(idx + 1) % list.length]!);
              }}
              className="h-7 px-2 text-[11px] capitalize"
            >
              {orientation}
            </Button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {sb && !sb.localSandbox && !sb.signedIn && (
            <button
              type="button"
              onClick={() => {
                pendingLiveRequestRef.current = null;
                setMobileMenuOpen(false);
                setLocalLoginError(null);
                setLoginModalOpen(true);
              }}
              className="mr-0.5 hidden h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-primary/35 bg-primary/10 px-2.5 text-[11px] font-medium text-foreground transition-colors hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:inline-flex"
            >
              {sb.loggingIn ? (
                <Spinner size="sm" className="h-3 w-3 shrink-0" />
              ) : (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
              )}
              <span>{sb.loggingIn ? "Signing in…" : "Sign in"}</span>
            </button>
          )}
          <Button
            size="sm"
            variant={jumpOpen ? "secondary" : "ghost"}
            aria-label="Jump to screen"
            onClick={() => {
              setMobileMenuOpen(false);
              setJumpQuery("");
              setJumpIndex(0);
              setJumpOpen((o) => !o);
            }}
            className="h-8 w-8 p-0"
          >
            <SearchIcon />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode`}
            onClick={toggleCompactTheme}
            className="h-8 w-8 p-0"
          >
            <ThemeIcon theme={theme} />
          </Button>
          <Button
            size="sm"
            variant={drawerOpen ? "secondary" : "ghost"}
            aria-label="Comments"
            onClick={() => {
              setMobileMenuOpen(false);
              setDrawerOpen((o) => !o);
            }}
            className="relative h-8 gap-1 px-2 text-xs"
          >
            <CommentIcon />
            {openComments.length > 0 && (
              <Badge variant="default" className="px-1 py-0 text-[10px] leading-4 tabular-nums">
                {openComments.length}
              </Badge>
            )}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Refresh screens"
            disabled={Boolean(data?.syncing)}
            onClick={() => void triggerSync({ fresh: true })}
            className="h-8 w-8 p-0 text-xs"
          >
            {data?.syncing ? <Spinner size="sm" /> : "↻"}
          </Button>
        </div>
      </header>

      {/* Mobile Platform & Options Popover (sibling of header so backdrop-blur never traps fixed stacking) */}
      {mobileMenuOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-background/40 backdrop-blur-[1px] lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="fixed inset-x-2 top-15 z-50 rounded-2xl border border-border bg-card p-2.5 shadow-2xl lg:hidden">
            <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-border px-1.5 pb-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">
                  {data?.snapshot.appName || "Disposabl Canvas"}
                </span>
                {data?.snapshot.branch && (
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {data.snapshot.branch}
                  </Badge>
                )}
              </div>
              {sb &&
                !sb.localSandbox &&
                (!sb.signedIn ? (
                  <button
                    type="button"
                    onClick={() => {
                      pendingLiveRequestRef.current = null;
                      setMobileMenuOpen(false);
                      setLocalLoginError(null);
                      setLoginModalOpen(true);
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-foreground transition-colors hover:bg-primary/15"
                  >
                    {sb.loggingIn ? (
                      <Spinner size="sm" className="h-2.5 w-2.5 shrink-0" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                    )}
                    <span>{sb.loggingIn ? "Signing in…" : "Sign in"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      pendingLiveRequestRef.current = null;
                      setMobileMenuOpen(false);
                      setSandboxModalOpen(true);
                    }}
                    className={cn(
                      "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                      sb.connected
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
                        : isRedSandbox
                          ? "border-destructive/40 bg-destructive/15 text-destructive"
                          : "border-border bg-secondary text-muted-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        sb.connected
                          ? "bg-emerald-500"
                          : isRedSandbox
                            ? "bg-destructive"
                            : sb.sandboxRunning
                              ? "bg-amber-400"
                              : "bg-muted-foreground/50",
                      )}
                    />
                    {sb.connected ? "Mobile Live" : isRedSandbox ? "Sandbox Off" : "Connect"}
                  </button>
                ))}
            </div>

            <div className="grid grid-cols-2 gap-1">
              <Button
                size="sm"
                variant={target === "all" ? "default" : "ghost"}
                onClick={handleSelectAllPlatforms}
                className="h-9 justify-start gap-2 px-2.5 text-xs"
              >
                <PlatformIcon id="all" />
                <span>All screens</span>
              </Button>
              {(data?.snapshot.targets ?? []).map((t) => {
                const active = t.id === target;
                const isNative = t.engine === "peach";
                return (
                  <Button
                    key={t.id}
                    size="sm"
                    variant={active ? "default" : "ghost"}
                    onClick={() => void handleSelectPlatform(t)}
                    className="h-9 justify-start gap-2 px-2.5 text-xs"
                  >
                    <PlatformIcon id={t.id} />
                    <span className="truncate">{t.shortLabel}</span>
                    {isNative ? (
                      <span
                        className={cn(
                          "ml-auto h-1.5 w-1.5 shrink-0 rounded-full",
                          !t.locked
                            ? "bg-emerald-500"
                            : isRedSandbox
                              ? "bg-destructive"
                              : sb?.sandboxRunning
                                ? "bg-amber-400"
                                : "bg-muted-foreground/45",
                        )}
                      />
                    ) : null}
                  </Button>
                );
              })}
            </div>

            <div className="mt-2 space-y-2 border-t border-border pt-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(["signed-out", "signed-in"] as SessionId[]).map((sid) => {
                  const active = activeSessions.includes(sid);
                  const isSigningInChip = sid === "signed-in" && signingIn;
                  return (
                    <button
                      key={sid}
                      type="button"
                      disabled={isSigningInChip}
                      aria-pressed={active}
                      onClick={(e) => toggleSessionChip(sid, e.altKey)}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors",
                        active
                          ? "border-foreground/20 bg-foreground/10 text-foreground"
                          : "border-border/70 bg-transparent text-muted-foreground",
                      )}
                    >
                      {isSigningInChip ? (
                        <Spinner size="sm" className="h-3.5 w-3.5" />
                      ) : (
                        <StateCheckDot active={active} />
                      )}
                      <span>{sid === "signed-in" ? "Signed in" : "Signed out"}</span>
                    </button>
                  );
                })}
                {(["light", "dark"] as Theme[]).map((th) => {
                  const active = activeThemes.includes(th);
                  return (
                    <button
                      key={th}
                      type="button"
                      aria-pressed={active}
                      onClick={(e) => toggleThemeChip(th, e.altKey)}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors",
                        active
                          ? "border-foreground/20 bg-foreground/10 text-foreground"
                          : "border-border/70 bg-transparent text-muted-foreground",
                      )}
                    >
                      <StateCheckDot active={active} />
                      <ThemeIcon theme={th} />
                      <span>{th === "dark" ? "Dark" : "Light"}</span>
                    </button>
                  );
                })}
                {savedStates.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={showSavedStates}
                    onClick={() =>
                      applyAndPersistBoardConfig({ showSavedStates: !showSavedStates })
                    }
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors",
                      showSavedStates
                        ? "border-foreground/20 bg-foreground/10 text-foreground"
                        : "border-border/70 bg-transparent text-muted-foreground",
                    )}
                  >
                    <StateCheckDot active={showSavedStates} />
                    <span>Saved ({savedStates.length})</span>
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <div
                  role="radiogroup"
                  aria-label="State layout"
                  className="inline-flex items-center gap-0.5 rounded-lg border border-border/70 bg-secondary/70 p-0.5"
                >
                  {(["stacked", "grouped"] as BoardLayoutMode[]).map((mode) => {
                    const active = boardLayoutMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => applyAndPersistBoardConfig({ layout: mode })}
                        className={cn(
                          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                          active
                            ? "bg-primary text-primary-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {mode === "stacked" ? <StackLayoutIcon /> : <GroupLayoutIcon />}
                        <span>{mode === "stacked" ? "Stack" : "Group"}</span>
                      </button>
                    );
                  })}
                </div>

                {scrollableScreenKeys.length > 0 && (
                  <Button
                    size="sm"
                    variant={anyExpanded ? "secondary" : "ghost"}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      toggleExpandAll();
                    }}
                    className="h-8 gap-1.5 px-2.5 text-xs"
                  >
                    <ExpandCollapseIcon expanded={anyExpanded} size={13} />
                    <span>{anyExpanded ? "Collapse" : "Expand"}</span>
                  </Button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Desktop Docked Two-Tier Studio Header (>= lg) — locked 89px height, zero shift */}
      <header
        ref={desktopHeaderRef}
        className="fixed inset-x-0 top-0 z-40 hidden border-b border-border bg-card/95 backdrop-blur-md lg:block"
      >
        {/* Primary Bar (48px): Brand/Status | Platform Tabs ONLY | Screens/Comments/Refresh */}
        <div className="grid h-12 grid-cols-[minmax(160px,1fr)_auto_minmax(180px,1fr)] items-center gap-3 px-4">
          {/* Left cell */}
          <div className="flex min-w-0 items-center gap-2 justify-self-start">
            <a
              id="app-brand"
              href={data?.devUrl || "#"}
              target="_blank"
              rel="noopener noreferrer"
              data-tip={data?.devUrl ? `Open live app (${data.devUrl})` : "Live app"}
              data-tip-align="start"
              className="truncate text-sm font-semibold tracking-tight text-foreground no-underline hover:opacity-80"
            >
              {data?.snapshot.appName || "Disposabl Canvas"}
            </a>
            {data?.snapshot.branch && (
              <Badge variant="secondary" className="max-w-[128px] shrink-0 font-mono text-[11px]">
                <span className="truncate">{data.snapshot.branch}</span>
              </Badge>
            )}
            {sb &&
              !sb.localSandbox &&
              (() => {
                if (!sb.signedIn) {
                  const isLoggingIn = Boolean(sb.loggingIn);
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        pendingLiveRequestRef.current = null;
                        setLocalLoginError(null);
                        setLoginModalOpen(true);
                      }}
                      data-tip={
                        isLoggingIn
                          ? "Waiting for Disposabl browser approval — click to view link & code"
                          : "Sign in to Disposabl CLI on this machine"
                      }
                      className={cn(
                        "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                        isLoggingIn
                          ? "border-primary/45 bg-primary/15"
                          : "border-primary/35 bg-primary/10 hover:bg-primary/15",
                      )}
                    >
                      {isLoggingIn ? (
                        <Spinner size="sm" className="h-3 w-3 shrink-0" />
                      ) : (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                      )}
                      <span>{isLoggingIn ? "Signing in…" : "Sign in"}</span>
                    </button>
                  );
                }
                const hasCreditCount = sb.signedIn && typeof sb.credits === "number";
                const rawCredits = hasCreditCount ? (sb.credits as number) : null;
                const creditShort =
                  rawCredits !== null
                    ? rawCredits > 0 && rawCredits < 1
                      ? "< 1 credit"
                      : `${Math.floor(rawCredits).toLocaleString()} credits`
                    : null;
                const outOfCredits =
                  !sb.connected &&
                  (sb.disconnectedReason === "credits" || (rawCredits !== null && rawCredits <= 0));
                return (
                  <button
                    type="button"
                    onClick={() => {
                      pendingLiveRequestRef.current = null;
                      setSandboxModalOpen(true);
                    }}
                    data-tip={
                      sb.connected
                        ? `Cloud mobile sandbox connected${creditShort ? ` · ${creditShort}` : ""}`
                        : outOfCredits
                          ? "Out of Disposabl credits — click to top up billing"
                          : sb.disconnectedReason === "stopped"
                            ? "Mobile sandbox stopped — click to reconnect"
                            : sb.sandboxRunning
                              ? "Running sandbox detected — click any mobile platform"
                              : "Connect Disposabl mobile simulators (iPhone, iPhone Duo, Android)"
                    }
                    className={cn(
                      "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      sb.connected
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
                        : outOfCredits || isRedSandbox
                          ? "border-destructive/40 bg-destructive/15 text-destructive"
                          : "border-border bg-secondary/70 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        sb.connected
                          ? "bg-emerald-500"
                          : outOfCredits || isRedSandbox
                            ? "bg-destructive"
                            : sb.sandboxRunning
                              ? "bg-amber-400"
                              : "bg-muted-foreground/50",
                      )}
                    />
                    <span className="tabular-nums">
                      {sb.connected
                        ? "Mobile Live"
                        : outOfCredits
                          ? "0 credits"
                          : isRedSandbox
                            ? "Sandbox Off"
                            : "Connect Mobile"}
                    </span>
                  </button>
                );
              })()}
          </div>

          {/* Center cell: ONLY Platform Segmented Tabs (zero dynamic additions/removals, uniform font-medium) */}
          <nav
            aria-label="Platforms"
            className="inline-flex shrink-0 items-center gap-0.5 justify-self-center rounded-lg border border-border/60 bg-secondary/70 p-0.5"
          >
            <button
              type="button"
              aria-pressed={target === "all"}
              data-tip="Show all platforms and screens together"
              onClick={handleSelectAllPlatforms}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring xl:px-2.5",
                target === "all"
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
              )}
            >
              <PlatformIcon id="all" />
              <span>All</span>
            </button>
            {(data?.snapshot.targets ?? []).map((t) => {
              const active = t.id === target;
              const isNative = t.engine === "peach";
              const isTargetSyncing = syncingTargetsSet.has(t.id);
              const tip =
                isNative && t.locked
                  ? isRedSandbox
                    ? `${t.label} — Sandbox disconnected, click to reconnect`
                    : `${t.label} — Click to connect mobile simulator`
                  : isTargetSyncing
                    ? `${t.label} — Updating`
                    : t.label;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={active}
                  data-tip={tip}
                  onClick={() => void handleSelectPlatform(t)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring xl:px-2.5",
                    active
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                  )}
                >
                  <PlatformIcon id={t.id} />
                  <span>{t.shortLabel}</span>
                  {isNative ? (
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        !t.locked
                          ? "bg-emerald-500"
                          : isRedSandbox
                            ? "bg-destructive"
                            : sb?.sandboxRunning
                              ? "bg-amber-400"
                              : "bg-muted-foreground/45",
                      )}
                    />
                  ) : null}
                </button>
              );
            })}
          </nav>

          {/* Right cell: Screens ⌘K + Comments + Refresh (fixed widths so nothing shifts) */}
          <div className="flex shrink-0 items-center gap-1.5 justify-self-end">
            <Button
              size="sm"
              variant={jumpOpen ? "secondary" : "ghost"}
              aria-label="Jump to screen (⌘K)"
              data-tip="Jump to screen (⌘K)"
              onClick={() => {
                setJumpQuery("");
                setJumpIndex(0);
                setJumpOpen((o) => !o);
              }}
              className="h-8 gap-1.5 whitespace-nowrap px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <SearchIcon size={13} />
              <span>Screens</span>
              <kbd className="rounded border border-border bg-secondary/70 px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
                ⌘K
              </kbd>
            </Button>
            <Button
              size="sm"
              variant={drawerOpen ? "secondary" : "ghost"}
              onClick={() => setDrawerOpen((o) => !o)}
              className="h-8 gap-1.5 whitespace-nowrap px-2.5 text-xs font-medium"
            >
              <span>Comments</span>
              {openComments.length > 0 && (
                <Badge variant="default" className="px-1.5 py-0 text-[10px] tabular-nums">
                  {openComments.length}
                </Badge>
              )}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={Boolean(data?.syncing)}
              data-tip="Refresh all active states"
              data-tip-align="end"
              onClick={() => void triggerSync({ fresh: true })}
              className="h-8 w-[84px] justify-center gap-1.5 whitespace-nowrap px-2 text-xs font-medium"
            >
              <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                {data?.syncing ? <Spinner size="sm" className="h-3 w-3" /> : "↻"}
              </span>
              <span>Refresh</span>
            </Button>
          </div>
        </div>

        {/* Secondary State & Controls Bar (40px, ALWAYS rendered so height is locked at 89px) */}
        <div className="flex h-10 items-center justify-between gap-3 border-t border-border/60 bg-background/70 px-4">
          {/* Left: Multi-State Toggles & Layout Mode */}
          <div className="flex min-w-0 items-center gap-2">
            {/* Auth States Multi-Toggle */}
            <div role="group" aria-label="Auth states" className="inline-flex items-center gap-1">
              {(["signed-out", "signed-in"] as SessionId[]).map((sid) => {
                const active = activeSessions.includes(sid);
                const isSigningInChip = sid === "signed-in" && signingIn;
                const label = sid === "signed-in" ? "Signed in" : "Signed out";
                const tip =
                  sid === "signed-in"
                    ? active
                      ? signedInSessionInfo?.email
                        ? `Signed in (${signedInSessionInfo.email}) — click to hide (Alt-click to solo)`
                        : "Signed in active — click to hide (Alt-click to solo)"
                      : "Show Signed in state (auto-creates dev Canvas user if needed)"
                    : active
                      ? "Signed out active — click to hide (Alt-click to solo)"
                      : "Show Signed out state";
                return (
                  <button
                    key={sid}
                    type="button"
                    disabled={isSigningInChip}
                    aria-pressed={active}
                    data-tip={tip}
                    data-tip-align={sid === "signed-out" ? "start" : undefined}
                    onClick={(e) => toggleSessionChip(sid, e.altKey)}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60",
                      active
                        ? "border-foreground/20 bg-foreground/10 text-foreground"
                        : "border-transparent bg-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                    )}
                  >
                    <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                      {isSigningInChip ? (
                        <Spinner size="sm" className="h-3 w-3" />
                      ) : (
                        <StateCheckDot active={active} />
                      )}
                    </span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            <div className="h-4 w-px shrink-0 bg-border" />

            {/* Theme Multi-Toggle */}
            <div role="group" aria-label="Color themes" className="inline-flex items-center gap-1">
              {(["light", "dark"] as Theme[]).map((th) => {
                const active = activeThemes.includes(th);
                const label = th === "dark" ? "Dark" : "Light";
                return (
                  <button
                    key={th}
                    type="button"
                    aria-pressed={active}
                    data-tip={
                      active
                        ? `${label} theme active — click to hide (Alt-click to solo)`
                        : `Show ${label} theme alongside active states`
                    }
                    onClick={(e) => toggleThemeChip(th, e.altKey)}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      active
                        ? "border-foreground/20 bg-foreground/10 text-foreground"
                        : "border-transparent bg-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                    )}
                  >
                    <StateCheckDot active={active} />
                    <ThemeIcon theme={th} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {savedStates.length > 0 && (
              <>
                <div className="h-4 w-px shrink-0 bg-border" />
                <button
                  type="button"
                  aria-pressed={showSavedStates}
                  data-tip={
                    showSavedStates
                      ? "Hide saved interactive state cards"
                      : "Show saved interactive state cards"
                  }
                  onClick={() => applyAndPersistBoardConfig({ showSavedStates: !showSavedStates })}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    showSavedStates
                      ? "border-foreground/20 bg-foreground/10 text-foreground"
                      : "border-transparent bg-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                  )}
                >
                  <StateCheckDot active={showSavedStates} />
                  <BookmarkIcon size={12} />
                  <span className="tabular-nums">Saved ({savedStates.length})</span>
                </button>
              </>
            )}

            <div className="h-4 w-px shrink-0 bg-border" />

            {/* Layout Mode Segmented Control (Stack | Group) */}
            <div
              role="radiogroup"
              aria-label="State layout"
              className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/60 bg-secondary/70 p-0.5"
            >
              {(
                [
                  {
                    id: "stacked" as BoardLayoutMode,
                    label: "Stack",
                    tip: "Stack active states vertically below each screen",
                  },
                  {
                    id: "grouped" as BoardLayoutMode,
                    label: "Group",
                    tip: "Group screens into collapsible labeled bands by state",
                  },
                ] as const
              ).map((opt) => {
                const active = boardLayoutMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-tip={opt.tip}
                    onClick={() => applyAndPersistBoardConfig({ layout: opt.id })}
                    className={cn(
                      "inline-flex h-6 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-sm px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      active
                        ? "bg-primary text-primary-foreground shadow-xs"
                        : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                    )}
                  >
                    {opt.id === "stacked" ? <StackLayoutIcon /> : <GroupLayoutIcon />}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Contextual Platform Controls (NEVER shifts left controls or top tabs!) */}
          <div className="flex shrink-0 items-center gap-2">
            {activeTargetInfo && activeTargetInfo.orientations.length > 1 && (
              <div
                role="group"
                aria-label={`${activeTargetInfo.label} orientation`}
                className="inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-secondary/70 p-0.5"
              >
                {activeTargetInfo.orientations.map((o) => {
                  const active = orientation === o;
                  return (
                    <button
                      key={o}
                      type="button"
                      aria-pressed={active}
                      data-tip={`Orientation: ${o}`}
                      data-tip-align="end"
                      onClick={() => setTargetOrientation(activeTargetInfo.id, o)}
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center whitespace-nowrap rounded-sm px-2 text-[11px] font-medium capitalize transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                        active
                          ? "bg-primary text-primary-foreground shadow-xs"
                          : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                      )}
                    >
                      {o}
                    </button>
                  );
                })}
              </div>
            )}

            {scrollableScreenKeys.length > 0 && (
              <Button
                size="sm"
                variant={anyExpanded ? "secondary" : "ghost"}
                aria-label={anyExpanded ? "Collapse all pages" : "Expand all pages"}
                data-tip={
                  anyExpanded ? "Collapse all scrollable pages" : "Expand all scrollable pages"
                }
                data-tip-align="end"
                onClick={toggleExpandAll}
                className="h-7 min-w-[122px] justify-center gap-1.5 whitespace-nowrap px-2.5 text-xs font-medium"
              >
                <ExpandCollapseIcon expanded={anyExpanded} size={13} />
                <span>{anyExpanded ? "Collapse pages" : "Expand pages"}</span>
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* Infinite Pan/Zoom Dot-Grid Canvas (supports mouse drag, wheel/trackpad, 1-finger touch pan & 2-finger pinch zoom) */}
      <main
        ref={mainRef}
        className={cn(
          "canvas-dot-grid h-full w-full touch-none overscroll-none overflow-hidden",
          tool === "comment" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing",
        )}
        onPointerDown={(e) => {
          if (mobileMenuOpen) setMobileMenuOpen(false);
          const interactiveHit = (e.target as HTMLElement).closest("[data-card-interactive]");
          if (interactiveHit) return;
          if (e.pointerType === "mouse" && e.button !== 0) return;
          // In comment mode, leave single-pointer clicks completely uncaptured so click-to-comment hits cards cleanly.
          if (tool === "comment" && pointersRef.current.size === 0 && e.pointerType === "mouse") {
            return;
          }
          pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointersRef.current.size > 1) {
            cardClickRef.current = null;
          }
          if (pointersRef.current.size === 2) {
            dragRef.current = null;
            for (const pid of pointersRef.current.keys()) {
              try {
                e.currentTarget.setPointerCapture(pid);
              } catch {
                /* synthetic event */
              }
            }
            const pts = [...pointersRef.current.values()];
            const rect = e.currentTarget.getBoundingClientRect();
            const dist = Math.max(1, Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y));
            const cx = (pts[0]!.x + pts[1]!.x) / 2 - rect.left;
            const cy = (pts[0]!.y + pts[1]!.y) / 2 - rect.top;
            pinchRef.current = { dist, cx, cy, zoom: view.zoom, x: view.x, y: view.y };
            return;
          }
          if (pointersRef.current.size === 1 && tool === "browse") {
            // Delay setPointerCapture until pointer actually moves >= 4px so static card clicks & double-clicks never lose their target.
            dragRef.current = {
              sx: e.clientX,
              sy: e.clientY,
              px: view.x,
              py: view.y,
              pointerId: e.pointerId,
              captured: false,
            };
          }
        }}
        onPointerMove={(e) => {
          if (!pointersRef.current.has(e.pointerId)) return;
          pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointersRef.current.size === 2 && pinchRef.current) {
            const pts = [...pointersRef.current.values()];
            const rect = e.currentTarget.getBoundingClientRect();
            const dist = Math.max(1, Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y));
            const mx = (pts[0]!.x + pts[1]!.x) / 2 - rect.left;
            const my = (pts[0]!.y + pts[1]!.y) / 2 - rect.top;
            const start = pinchRef.current;
            const nextZoom = Math.max(
              MIN_BOARD_ZOOM,
              Math.min(2.5, start.zoom * (dist / start.dist)),
            );
            const ratio = nextZoom / start.zoom;
            userAdjustedViewRef.current = true;
            setView({
              zoom: nextZoom,
              x: mx - (start.cx - start.x) * ratio,
              y: my - (start.cy - start.y) * ratio,
            });
            return;
          }
          if (pointersRef.current.size === 1 && dragRef.current) {
            if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
              pointersRef.current.delete(e.pointerId);
              dragRef.current = null;
              return;
            }
            const dx = e.clientX - dragRef.current.sx;
            const dy = e.clientY - dragRef.current.sy;
            if (!dragRef.current.captured) {
              if (Math.hypot(dx, dy) < 4) return;
              dragRef.current.captured = true;
              try {
                e.currentTarget.setPointerCapture(dragRef.current.pointerId);
              } catch {
                /* synthetic event */
              }
            }
            const nextX = dragRef.current.px + dx;
            const nextY = dragRef.current.py + dy;
            userAdjustedViewRef.current = true;
            setView((v) => ({ ...v, x: nextX, y: nextY }));
          }
        }}
        onPointerUp={(e) => {
          pointersRef.current.delete(e.pointerId);
          try {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {
            /* ignore */
          }
          if (pointersRef.current.size < 2) {
            pinchRef.current = null;
          }
          if (pointersRef.current.size === 1 && tool === "browse") {
            const [[remId, rem]] = pointersRef.current.entries();
            if (rem) {
              setView((v) => {
                dragRef.current = {
                  sx: rem.x,
                  sy: rem.y,
                  px: v.x,
                  py: v.y,
                  pointerId: remId,
                  captured: false,
                };
                return v;
              });
            }
          } else {
            dragRef.current = null;
          }
        }}
        onPointerCancel={(e) => {
          pointersRef.current.delete(e.pointerId);
          if (pointersRef.current.size < 2) pinchRef.current = null;
          if (pointersRef.current.size === 0) dragRef.current = null;
        }}
      >
        <div
          ref={stageRef}
          style={{
            transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})`,
            transformOrigin: "0 0",
            width: boardLayout.stageWidth,
            columnGap: BOARD_SECTION_GAP,
          }}
          className="flex flex-wrap items-start p-5 sm:p-6"
        >
          {boardSections.map((section, secIdx) => {
            const secTarget = section.targetInfo;
            const secOrient = section.orientation;
            const secSyncing = syncingTargetsSet.has(secTarget.id);
            const isSectionLocked = secTarget.engine === "peach" && secTarget.locked;
            const hasAnyCachedFrames = section.hasCachedFrames;
            const showLockedPlaceholder = isSectionLocked && !hasAnyCachedFrames;
            const showSectionHeader = target === "all";
            const rowIndex = boardLayout.rowIndexByTarget.get(secTarget.id) ?? 0;
            const startsNewRow = secIdx > 0 && boardLayout.rowStartIds.has(secTarget.id);
            const secCardDims = defaultCardDimensions(secTarget.id, secOrient);
            const secWorldW = showLockedPlaceholder
              ? 390
              : section.screens.length * secCardDims.w +
                Math.max(0, section.screens.length - 1) * BOARD_CARD_GAP;
            const desiredHdrScale = showSectionHeader
              ? Math.min(4.2, Math.max(1, 0.78 / Math.max(zoom, MIN_BOARD_ZOOM)))
              : 1;
            const hdrBaseW = isSectionLocked && hasAnyCachedFrames ? 390 : 230;
            const secHdrScale = Math.min(desiredHdrScale, Math.max(1, (secWorldW - 16) / hdrBaseW));

            return (
              <React.Fragment key={secTarget.id}>
                {secIdx > 0 && (
                  <div aria-hidden="true" className={startsNewRow ? "h-0 basis-full" : "hidden"} />
                )}
                <section
                  data-platform-section={secTarget.id}
                  className={cn("flex shrink-0 flex-col gap-3", rowIndex > 0 && "mt-10")}
                >
                  {showSectionHeader && (
                    <div style={{ height: Math.ceil(38 * secHdrScale) }} className="relative">
                      <div
                        style={{
                          transform: `scale(${secHdrScale})`,
                          transformOrigin: "0 0",
                        }}
                        className="flex w-max items-center gap-3 px-1"
                      >
                        <button
                          type="button"
                          data-card-interactive="1"
                          onPointerDown={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={() => void handleSelectPlatform(secTarget)}
                          className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border/80 bg-card/85 px-3 py-1.5 text-sm font-semibold text-foreground shadow-xs backdrop-blur-sm transition-colors hover:bg-accent"
                        >
                          <PlatformIcon id={secTarget.id} />
                          <span>{secTarget.label}</span>
                          <span className="font-mono text-xs font-normal text-muted-foreground">
                            {section.screens.length}{" "}
                            {section.screens.length === 1 ? "screen" : "screens"}
                          </span>
                          {secTarget.engine === "peach" ? (
                            <span
                              className={cn(
                                "h-2 w-2 rounded-full",
                                !secTarget.locked
                                  ? "bg-emerald-500"
                                  : isRedSandbox
                                    ? "bg-destructive"
                                    : sb?.sandboxRunning
                                      ? "bg-amber-400"
                                      : "bg-muted-foreground/45",
                              )}
                            />
                          ) : null}
                          {secSyncing ? (
                            <span className="text-[11px] font-normal text-muted-foreground">
                              Updating
                            </span>
                          ) : null}
                        </button>

                        {!showLockedPlaceholder && secTarget.orientations.length > 1 && (
                          <div
                            data-card-interactive="1"
                            onPointerDown={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-0.5 rounded-lg border border-border/80 bg-card/80 p-0.5 backdrop-blur-sm"
                          >
                            {secTarget.orientations.map((o) => (
                              <Button
                                key={o}
                                size="sm"
                                variant={secOrient === o ? "secondary" : "ghost"}
                                onClick={() => setTargetOrientation(secTarget.id, o)}
                                className="h-7 px-2 text-[11px] capitalize"
                              >
                                {o}
                              </Button>
                            ))}
                          </div>
                        )}

                        {isSectionLocked && hasAnyCachedFrames && (
                          <button
                            type="button"
                            data-card-interactive="1"
                            onPointerDown={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={() => {
                              pendingLiveRequestRef.current = null;
                              setPendingMobileTarget(secTarget.id);
                              setSandboxModalOpen(true);
                            }}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-card/85 px-2.5 py-1.5 text-xs font-medium text-muted-foreground shadow-xs backdrop-blur-sm transition-colors hover:bg-accent hover:text-foreground"
                          >
                            <span
                              className={cn(
                                "h-1.5 w-1.5 rounded-full",
                                isRedSandbox ? "bg-destructive" : "bg-amber-400",
                              )}
                            />
                            <span>Cached · Connect for live</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {!showSectionHeader && isSectionLocked && hasAnyCachedFrames && (
                    <div className="flex items-center gap-2 px-1">
                      <button
                        type="button"
                        data-card-interactive="1"
                        onPointerDown={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={() => {
                          pendingLiveRequestRef.current = null;
                          setPendingMobileTarget(secTarget.id);
                          setSandboxModalOpen(true);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-card/90 px-2.5 py-1 text-xs font-medium text-muted-foreground shadow-xs backdrop-blur-sm transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            isRedSandbox ? "bg-destructive" : "bg-amber-400",
                          )}
                        />
                        <span>Cached · Connect for live</span>
                      </button>
                    </div>
                  )}

                  {showLockedPlaceholder ? (
                    <div
                      data-card-interactive="1"
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      className="flex w-[390px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-card/70 px-6 py-10 text-center text-sm text-muted-foreground"
                    >
                      <PlatformIcon id={secTarget.id} />
                      <span className="font-medium text-foreground">
                        {secTarget.label} simulator not connected
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Connect your Disposabl mobile sandbox to stream {secTarget.label} screens
                        here.
                      </span>
                      <Button
                        size="sm"
                        onClick={() => {
                          pendingLiveRequestRef.current = null;
                          setPendingMobileTarget(secTarget.id);
                          setSandboxModalOpen(true);
                        }}
                      >
                        Connect Mobile Sandbox
                      </Button>
                    </div>
                  ) : boardLayoutMode === "grouped" ? (
                    (() => {
                      const secSavedStates = visibleSavedStates.filter(
                        (st) => st.target === secTarget.id && st.orientation === secOrient,
                      );
                      const savedByGroup = new Map<string, SavedScreenState[]>();
                      for (const st of secSavedStates) {
                        const g = st.group?.trim() || "Saved states";
                        const list = savedByGroup.get(g) ?? [];
                        list.push(st);
                        savedByGroup.set(g, list);
                      }
                      const orderedSavedGroups = [...savedByGroup.entries()].sort(([a], [b]) => {
                        if (a === "Saved states" && b !== "Saved states") return 1;
                        if (b === "Saved states" && a !== "Saved states") return -1;
                        return a.localeCompare(b);
                      });

                      return (
                        <div className="flex flex-col gap-6">
                          {activeStates.map((st, stateIdx) => {
                            const groupKey = `${secTarget.id}:state:${st.key}`;
                            const isCollapsed = collapsedGroupsSet.has(groupKey);
                            const groupOpenComments = openComments.filter(
                              (c) =>
                                c.target === secTarget.id &&
                                c.theme === st.theme &&
                                c.orientation === secOrient &&
                                c.sessionId === st.sessionId,
                            ).length;

                            return (
                              <div
                                key={groupKey}
                                data-state-group={groupKey}
                                className="rounded-2xl border border-border/70 bg-card/35 p-5"
                              >
                                <button
                                  type="button"
                                  data-card-interactive="1"
                                  aria-expanded={!isCollapsed}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onClick={() => toggleGroupCollapsed(groupKey)}
                                  className="flex w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                >
                                  <ChevronRightIcon size={15} rotated={!isCollapsed} />
                                  {activeThemes.length > 1 ? (
                                    <ThemeIcon theme={st.theme} />
                                  ) : (
                                    <span
                                      className={cn(
                                        "h-2 w-2 rounded-full",
                                        st.sessionId === "signed-in"
                                          ? "bg-emerald-500"
                                          : "bg-muted-foreground/60",
                                      )}
                                    />
                                  )}
                                  <span className="text-sm font-semibold text-foreground">
                                    {st.label}
                                  </span>
                                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                                    {section.screens.length}{" "}
                                    {section.screens.length === 1 ? "screen" : "screens"}
                                  </span>
                                  {groupOpenComments > 0 && (
                                    <Badge
                                      variant="secondary"
                                      className="px-1.5 py-0 text-[10px] tabular-nums"
                                    >
                                      {groupOpenComments} open
                                    </Badge>
                                  )}
                                </button>

                                {!isCollapsed && (
                                  <div className="mt-4 inline-flex w-max flex-nowrap items-start gap-10">
                                    {section.screens.map((screen) =>
                                      renderBuiltInCard(
                                        secTarget,
                                        secOrient,
                                        secSyncing,
                                        isSectionLocked,
                                        screen,
                                        st,
                                        {
                                          showScreenHeader: true,
                                          showStateChip: false,
                                          isPrimaryForScreen: stateIdx === 0,
                                        },
                                      ),
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}

                          {orderedSavedGroups.map(([groupName, items]) => {
                            const groupKey = `${secTarget.id}:saved:${groupName}`;
                            const isCollapsed = collapsedGroupsSet.has(groupKey);
                            return (
                              <div
                                key={groupKey}
                                data-state-group={groupKey}
                                className="rounded-2xl border border-primary/25 bg-card/35 p-5"
                              >
                                <button
                                  type="button"
                                  data-card-interactive="1"
                                  aria-expanded={!isCollapsed}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onClick={() => toggleGroupCollapsed(groupKey)}
                                  className="flex w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                >
                                  <ChevronRightIcon size={15} rotated={!isCollapsed} />
                                  <BookmarkIcon size={14} />
                                  <span className="text-sm font-semibold text-foreground">
                                    {groupName}
                                  </span>
                                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                                    {items.length} {items.length === 1 ? "state" : "states"}
                                  </span>
                                </button>

                                {!isCollapsed && (
                                  <div className="mt-4 inline-flex w-max flex-nowrap items-start gap-10">
                                    {items.map((savedSt) => {
                                      const matchedScreen = section.screens.find(
                                        (s) =>
                                          s.id === savedSt.screenId || s.route === savedSt.route,
                                      );
                                      return renderSavedStateCard(
                                        secTarget,
                                        savedSt,
                                        matchedScreen,
                                        { mode: "grouped" },
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()
                  ) : (
                    <div className="inline-flex w-max flex-nowrap items-start gap-10">
                      {section.screens.map((screen) => {
                        const screenSavedStates = visibleSavedStates.filter(
                          (st) =>
                            st.target === secTarget.id &&
                            st.orientation === secOrient &&
                            st.screenId === screen.id,
                        );
                        const hasMultiInColumn =
                          activeStates.length > 1 || screenSavedStates.length > 0;
                        if (!hasMultiInColumn) {
                          return renderBuiltInCard(
                            secTarget,
                            secOrient,
                            secSyncing,
                            isSectionLocked,
                            screen,
                            activeStates[0]!,
                            {
                              showScreenHeader: true,
                              showStateChip: false,
                              isPrimaryForScreen: true,
                            },
                          );
                        }
                        const totalColumnStates = activeStates.length + screenSavedStates.length;
                        return (
                          <div
                            key={`${secTarget.id}:${screen.id}:column`}
                            className="flex shrink-0 flex-col gap-6"
                          >
                            <div className="flex items-center justify-between gap-2 border-b border-border/60 px-1 pb-2 text-xs">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate font-semibold text-foreground">
                                  {screen.label}
                                </span>
                                <span className="truncate font-mono text-muted-foreground">
                                  {screen.route}
                                </span>
                              </div>
                              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                                {totalColumnStates} states
                              </span>
                            </div>
                            {activeStates.map((st, idx) =>
                              renderBuiltInCard(
                                secTarget,
                                secOrient,
                                secSyncing,
                                isSectionLocked,
                                screen,
                                st,
                                {
                                  showScreenHeader: false,
                                  showStateChip: true,
                                  isPrimaryForScreen: idx === 0,
                                },
                              ),
                            )}
                            {screenSavedStates.map((savedSt) =>
                              renderSavedStateCard(secTarget, savedSt, screen, { mode: "stacked" }),
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </React.Fragment>
            );
          })}
        </div>
      </main>

      {/* Bottom Floating Dock — fits cleanly on 360px+ mobile web with no overflow */}
      <div className="fixed bottom-2.5 left-1/2 z-40 flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-1 rounded-2xl border border-border bg-card/95 p-1 shadow-xl backdrop-blur-md sm:bottom-4 sm:gap-1.5 sm:p-1.5">
        <Button
          size="sm"
          variant={tool === "browse" ? "default" : "ghost"}
          onClick={() => setTool("browse")}
          className="h-8 px-2.5 text-xs sm:px-3"
        >
          {liveCard ? "Interact" : "Browse"}
          <span className="ml-1 hidden opacity-60 sm:inline">V</span>
        </Button>
        <Button
          size="sm"
          variant={tool === "comment" ? "default" : "ghost"}
          onClick={() => setTool("comment")}
          className="h-8 px-2.5 text-xs sm:px-3"
        >
          Comment
          <span className="ml-1 hidden opacity-60 sm:inline">C</span>
        </Button>
        <div className="mx-0.5 h-4 w-px bg-border sm:mx-1" />
        <Button
          size="sm"
          variant="ghost"
          aria-label="Zoom out"
          onClick={() => zoomAt(1 / 1.25)}
          className="h-8 w-7 p-0 text-xs sm:w-8"
        >
          −
        </Button>
        <button
          type="button"
          onClick={() => resetView()}
          aria-label="Reset zoom to fit"
          className="w-10 cursor-pointer border-0 bg-transparent p-0 text-center font-mono text-xs text-muted-foreground hover:text-foreground sm:w-11"
        >
          {Math.round(zoom * 100)}%
        </button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Zoom in"
          onClick={() => zoomAt(1.25)}
          className="h-8 w-7 p-0 text-xs sm:w-8"
        >
          +
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => resetView()}
          className="hidden h-8 px-2 text-xs sm:inline-flex"
        >
          Fit
        </Button>
        {openComments.length > 0 && (
          <>
            <div className="mx-0.5 h-4 w-px bg-border sm:mx-1" />
            <Button
              size="sm"
              variant="default"
              id="dock-copy-btn"
              onClick={() => void handleCopyPrompt()}
              className="h-8 gap-1.5 whitespace-nowrap px-2.5 text-xs sm:px-3"
            >
              <CopyIcon size={13} />
              {copied ? "Copied ✓" : `Copy prompt (${openComments.length})`}
            </Button>
          </>
        )}
      </div>

      {/* Quick Screen Jump Palette (⌘K) — uses Dialog primitive for aria-modal, focus trap & focus restore */}
      <Dialog open={jumpOpen} onOpenChange={setJumpOpen}>
        <DialogContent
          showCloseButton={false}
          onKeyDown={(e) => {
            const targetEl = e.target as HTMLElement | null;
            const inInput = targetEl?.tagName === "INPUT";
            if (e.key === "ArrowDown") {
              e.preventDefault();
              if (jumpItems.length > 0) {
                const nextIdx = (jumpIndex + 1) % jumpItems.length;
                setJumpIndex(nextIdx);
                if (!inInput) jumpListItemRefs.current[nextIdx]?.focus();
              }
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              if (jumpItems.length > 0) {
                const nextIdx = (jumpIndex - 1 + jumpItems.length) % jumpItems.length;
                setJumpIndex(nextIdx);
                if (!inInput) jumpListItemRefs.current[nextIdx]?.focus();
              }
            } else if (e.key === "Enter" && inInput) {
              e.preventDefault();
              const picked = jumpItems[jumpIndex];
              if (picked) handleSelectJumpItem(picked);
            }
          }}
          className="gap-0 overflow-hidden p-0 sm:max-w-md"
        >
          <DialogHeader className="sr-only">
            <DialogTitle>Jump to screen</DialogTitle>
            <DialogDescription>Filter and jump to any screen on the canvas</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <SearchIcon size={14} />
            <Input
              autoFocus
              value={jumpQuery}
              onValueChange={(val) => {
                setJumpQuery(val);
                setJumpIndex(0);
              }}
              placeholder="Jump to screen or route…"
              aria-label="Filter screens by route or name"
              className="h-8 flex-1 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
            />
            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
              {jumpItems.length}
            </span>
          </div>
          <div
            role="listbox"
            aria-label="Matching screens"
            className="max-h-72 overflow-y-auto p-1.5"
          >
            {jumpItems.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                No screens match “{jumpQuery}”.
              </p>
            ) : (
              jumpItems.map((item, idx) => (
                <button
                  key={item.key}
                  ref={(el) => {
                    jumpListItemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={idx === jumpIndex}
                  onMouseEnter={() => setJumpIndex(idx)}
                  onFocus={() => setJumpIndex(idx)}
                  onClick={() => handleSelectJumpItem(item)}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border-0 px-2.5 py-2 text-left text-xs transition-colors",
                    idx === jumpIndex
                      ? "bg-accent text-accent-foreground"
                      : "bg-transparent text-foreground hover:bg-accent/60",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium">{item.screen.label}</span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {item.screen.route}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {item.openCount > 0 && (
                      <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                        {item.openCount}
                      </Badge>
                    )}
                    {target === "all" && (
                      <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                        {item.targetLabel}
                      </Badge>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Comments Drawer */}
      {drawerOpen && (
        <aside
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed inset-x-2 top-15 bottom-16 z-40 flex flex-col overflow-hidden rounded-2xl border border-border bg-card/95 shadow-2xl backdrop-blur-md sm:left-auto sm:top-16 sm:right-4 sm:bottom-20 sm:w-88 lg:top-[100px]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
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
                onClick={(e) => {
                  if (editingId === c.id) return;
                  if ((e.target as HTMLElement).closest("button,textarea,input,a")) return;
                  handleJumpToComment(c);
                }}
                className={cn(
                  "cursor-pointer rounded-xl border border-border bg-background/70 p-3 text-xs transition-colors hover:border-primary/40",
                  c.status === "resolved" && "opacity-55",
                )}
              >
                <div className="mb-1.5 flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleJumpToComment(c);
                      }}
                      className="max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left font-mono font-medium text-foreground hover:underline"
                    >
                      {c.route}
                    </button>
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px] capitalize">
                      {c.theme}
                    </Badge>
                    {c.sessionId === "signed-in" && (
                      <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                        signed-in
                      </Badge>
                    )}
                    {c.author === "agent" && (
                      <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                        Agent
                      </Badge>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="text-[10px] text-muted-foreground">{c.target}</span>
                    <button
                      type="button"
                      aria-label={`Copy prompt for ${c.route}`}
                      data-tip={copiedCommentId === c.id ? "Copied ✓" : "Copy prompt"}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleCopySingleComment(c.id);
                      }}
                      className="grid h-6 w-6 cursor-pointer place-items-center rounded border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      {copiedCommentId === c.id ? (
                        <span className="text-[11px] font-semibold text-emerald-500">✓</span>
                      ) : (
                        <CopyIcon size={12} />
                      )}
                    </button>
                  </div>
                </div>
                {(() => {
                  const stateLabel =
                    (c.savedStateId
                      ? savedStates.find((st) => st.id === c.savedStateId)?.name
                      : null) || c.interactionState;
                  if (!c.sourceLocation && !c.label && !stateLabel) return null;
                  return (
                    <div className="mb-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                      {stateLabel && (
                        <Badge variant="secondary" className="px-1.5 py-0 font-sans text-[10px]">
                          {stateLabel}
                        </Badge>
                      )}
                      {(c.sourceLocation || c.label) && (
                        <span className="truncate">{c.sourceLocation || c.label}</span>
                      )}
                    </div>
                  );
                })()}
                {editingId === c.id ? (
                  <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
                    <Textarea
                      value={editingBody}
                      onValueChange={setEditingBody}
                      rows={2}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingId(null);
                        }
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
                    onDoubleClick={(e) => {
                      e.stopPropagation();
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
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingId(c.id);
                      setEditingBody(c.body);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      void api(`/api/comments/${c.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({
                          status: c.status === "resolved" ? "open" : "resolved",
                        }),
                      }).then(() => loadState());
                    }}
                  >
                    {c.status === "resolved" ? "Reopen" : "Resolve"}
                  </button>
                  <button
                    type="button"
                    className="ml-auto cursor-pointer border-0 bg-transparent p-0 text-destructive hover:opacity-80"
                    onClick={(e) => {
                      e.stopPropagation();
                      void api(`/api/comments/${c.id}`, { method: "DELETE" }).then(() =>
                        loadState(),
                      );
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
          {openComments.length > 0 && (
            <div className="border-t border-border bg-card/95 p-3">
              <Button
                size="sm"
                variant="default"
                id="drawer-copy-prompt-btn"
                onClick={() => void handleCopyPrompt()}
                className="h-9 w-full justify-center gap-1.5 text-xs"
              >
                <CopyIcon size={13} />
                {copied ? "Copied prompt ✓" : `Copy prompt (${openComments.length})`}
              </Button>
            </div>
          )}
        </aside>
      )}

      {/* Save Interactive State Dialog */}
      <Dialog open={saveStateOpen} onOpenChange={(o) => !savingState && setSaveStateOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save Interactive State</DialogTitle>
            <DialogDescription>
              Capture the current live view of {liveCard?.route || "this screen"} as a persistent
              snapshot card on the Canvas board.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="save-state-name"
                className="block text-xs font-medium text-foreground"
              >
                State name
              </label>
              <Input
                id="save-state-name"
                autoFocus
                value={saveStateName}
                onValueChange={setSaveStateName}
                placeholder="e.g. Settings sheet open, Filter popover"
                className="min-h-10 text-xs"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && saveStateName.trim() && !savingState) {
                    e.preventDefault();
                    void handleSaveState();
                  }
                }}
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="save-state-group"
                className="block text-xs font-medium text-foreground"
              >
                Group <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <Input
                id="save-state-group"
                value={saveStateGroup}
                onValueChange={setSaveStateGroup}
                placeholder="e.g. Settings, Modals, Onboarding"
                className="min-h-10 text-xs"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && saveStateName.trim() && !savingState) {
                    e.preventDefault();
                    void handleSaveState();
                  }
                }}
              />
              {existingSavedGroups.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {existingSavedGroups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setSaveStateGroup(g)}
                      className={cn(
                        "cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
                        saveStateGroup.trim() === g
                          ? "border-primary bg-primary/15 text-foreground"
                          : "border-border bg-secondary/60 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={savingState}
              onClick={() => setSaveStateOpen(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void handleSaveState()}
              disabled={!saveStateName.trim() || savingState}
            >
              {savingState ? "Saving…" : "Save state"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Saved State Dialog */}
      <Dialog
        open={Boolean(editSavedState)}
        onOpenChange={(o) => !o && !updatingSavedState && setEditSavedState(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Saved State</DialogTitle>
            <DialogDescription>
              Rename or organize this saved state for {editSavedState?.route}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="edit-saved-state-name"
                className="block text-xs font-medium text-foreground"
              >
                State name
              </label>
              <Input
                id="edit-saved-state-name"
                autoFocus
                value={editSavedName}
                onValueChange={setEditSavedName}
                placeholder="State name"
                className="min-h-10 text-xs"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && editSavedName.trim() && !updatingSavedState) {
                    e.preventDefault();
                    void handleUpdateSavedState();
                  }
                }}
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="edit-saved-state-group"
                className="block text-xs font-medium text-foreground"
              >
                Group <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <Input
                id="edit-saved-state-group"
                value={editSavedGroup}
                onValueChange={setEditSavedGroup}
                placeholder="Leave blank for default Saved states"
                className="min-h-10 text-xs"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && editSavedName.trim() && !updatingSavedState) {
                    e.preventDefault();
                    void handleUpdateSavedState();
                  }
                }}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={updatingSavedState}
              onClick={() => setEditSavedState(null)}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void handleUpdateSavedState()}
              disabled={!editSavedName.trim() || updatingSavedState}
            >
              {updatingSavedState ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New Comment Dialog */}
      <Dialog open={Boolean(composer)} onOpenChange={(o) => !o && setComposer(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Comment on {composer?.screen.label}</DialogTitle>
            <DialogDescription>
              {composer?.savedStateName
                ? `Saved state: ${composer.savedStateName} · ${composer?.sourceLocation || composer?.label || composer?.screen.route}`
                : composer?.liveInteractive
                  ? `Live interactive state · ${composer?.sourceLocation || composer?.label || composer?.screen.route}`
                  : composer?.sourceLocation || composer?.label || composer?.screen.route}
            </DialogDescription>
          </DialogHeader>
          {(composer?.liveInteractive || composer?.savedStateName) && (
            <Input
              value={draftInteractionState}
              onValueChange={setDraftInteractionState}
              placeholder="Interaction state (optional, e.g. Dropdown open, Menu closed)"
              className="min-h-11 text-xs"
            />
          )}
          <Textarea
            autoFocus
            rows={3}
            value={draftBody}
            onValueChange={setDraftBody}
            placeholder={
              composer?.liveInteractive || composer?.savedStateName
                ? "Describe the interactive issue (e.g. clipped when open, focus not returned on close)…"
                : "Describe what should change… (Enter to post, Esc to dismiss)"
            }
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setComposer(null);
              }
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

      {/* Mobile Sandbox Connect / Reconnect / Billing Dialog with 3D iPhone Duo & Credits */}
      <Dialog
        open={sandboxModalOpen}
        onOpenChange={(open) => {
          if (open) setSandboxModalOpen(true);
          else closeSandboxModal();
        }}
      >
        <DialogContent showCloseButton={false} className="gap-0 overflow-hidden p-0">
          {(() => {
            const appName = data?.snapshot.appName || "Disposabl";
            const pendingLive = pendingLiveRequestRef.current;
            const hasCreditsNumber = sb?.signedIn && typeof sb.credits === "number";
            const rawCredits = hasCreditsNumber ? (sb.credits as number) : null;
            const creditWhole = rawCredits !== null ? Math.floor(rawCredits) : null;
            const creditsExhausted =
              (rawCredits !== null && rawCredits <= 0) || sb?.hasCredits === false;
            const isOutOfCredits =
              !sb?.connected && (sb?.disconnectedReason === "credits" || creditsExhausted);
            const isResuming = !sb?.connected && sb?.disconnectedReason === "stopped";
            const creditDisplay =
              rawCredits !== null
                ? rawCredits > 0 && rawCredits < 1
                  ? "< 1 credit available"
                  : `${(creditWhole as number).toLocaleString()} credits available`
                : null;
            const accountDotClass = !sb?.signedIn
              ? "bg-muted-foreground/50"
              : isOutOfCredits || creditsExhausted || refreshingBalance
                ? "bg-amber-400"
                : "bg-emerald-500";
            const accountTitle = !sb?.signedIn
              ? "Not signed in to Disposabl"
              : refreshingBalance && rawCredits === null
                ? "Checking Disposabl credits…"
                : creditsExhausted || isOutOfCredits
                  ? "Signed in · 0 credits remaining"
                  : creditDisplay
                    ? `Signed in · ${creditDisplay}`
                    : sb?.balanceError
                      ? "Signed in · Could not load credits"
                      : "Signed in · Ready to connect";
            const accountSub = !sb?.signedIn
              ? "Shared login across Canvas, browser & Disposabl CLI"
              : creditsExhausted || isOutOfCredits
                ? "Add credits in Billing to resume cloud mobile simulators"
                : `Disposabl CLI · ${sb?.origin || "www.disposabl.dev"}`;
            return (
              <>
                <div className="duo-hero">
                  <DialogClose
                    aria-label="Close"
                    className="absolute top-2 right-2 z-20 grid h-11 w-11 cursor-pointer place-items-center rounded-full border-0 bg-transparent text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M3.5 3.5l9 9m0-9-9 9"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  </DialogClose>
                  <div className="duo-stage" aria-hidden="true">
                    <div className="duo-device">
                      <div className="duo-half duo-left">
                        <div className="duo-screen">
                          <span className="duo-island" />
                          {!appIconFailed ? (
                            <img
                              src={`/api/app-icon?theme=${theme}`}
                              alt=""
                              className="duo-mini-icon"
                              onError={() => setAppIconFailed(true)}
                            />
                          ) : (
                            <span className="duo-mini-icon duo-mini-fallback">
                              {appName.slice(0, 1).toUpperCase()}
                            </span>
                          )}
                          <span className="duo-mini-title">{appName}</span>
                          <span className="duo-mini-pill" />
                        </div>
                      </div>
                      <div className="duo-hinge" />
                      <div className="duo-half duo-right">
                        <div className="duo-screen">
                          <div className="duo-mini-card">
                            <span className="duo-mini-line short" />
                            <span className="duo-mini-line" />
                            <div className="duo-mini-row">
                              <span className="duo-mini-chip" />
                              <span className="duo-mini-chip" />
                            </div>
                          </div>
                          <div className="duo-mini-card">
                            <span className="duo-mini-line short" />
                            <span className="duo-mini-line" />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="duo-posture-tag">
                    <span className="live-p" />
                    <span>iPhone · iPhone Duo (Folded → Book) · Android</span>
                  </div>
                </div>

                <div className="flex flex-col gap-3.5 p-5">
                  <DialogHeader className="pr-0">
                    <DialogTitle>
                      {isOutOfCredits
                        ? "Out of Disposabl Credits"
                        : sb?.connected
                          ? "Mobile Simulators Connected"
                          : isResuming
                            ? "Reconnect Mobile Sandbox"
                            : "Unlock Mobile Simulators"}
                    </DialogTitle>
                    <DialogDescription>
                      {isOutOfCredits
                        ? "Your cloud mobile sandbox paused because credits reached zero. Top up in Billing, then click Recheck & Connect. Web & Mobile Web keep running locally for free."
                        : sb?.connected
                          ? "Streaming live iPhone, iPhone Duo (Folded & Open), and Android simulators directly onto Canvas from your Disposabl sandbox."
                          : pendingLive
                            ? `Connect your Disposabl cloud sandbox to open ${pendingLive.screen.label} (${pendingLive.screen.route}) live. Unchanged screens stay served from cache for free.`
                            : isResuming
                              ? "Your mobile sandbox stopped to avoid idle compute charges. Reconnect to resume iPhone, iPhone Duo, and Android simulators."
                              : "Stream live iPhone, iPhone Duo, and Android simulators using your Disposabl CLI account. Already-running sandboxes connect automatically for free."}
                    </DialogDescription>
                  </DialogHeader>

                  {/* Disposabl Account & Credits Card */}
                  <div className="flex items-center justify-between gap-2.5 rounded-xl border border-border bg-background/80 px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", accountDotClass)} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <span className="truncate">{accountTitle}</span>
                          {sb?.plan && (
                            <Badge
                              variant="secondary"
                              className="px-1.5 py-0 text-[10px] capitalize"
                            >
                              {sb.plan}
                            </Badge>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {accountSub}
                        </div>
                      </div>
                    </div>
                    {sb?.signedIn && (
                      <div className="flex shrink-0 items-center gap-1">
                        {!isOutOfCredits && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              if (sb?.billingUrl && /^https?:\/\//i.test(sb.billingUrl)) {
                                window.open(sb.billingUrl, "_blank", "noopener,noreferrer");
                              }
                            }}
                            className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                          >
                            Add Credits ↗
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={refreshingBalance}
                          aria-label="Refresh credit balance"
                          data-tip="Refresh credit balance"
                          onClick={() => void refreshSandboxBalance(true)}
                          className="h-7 w-7 shrink-0 p-0 text-xs"
                        >
                          {refreshingBalance ? <Spinner size="sm" /> : "↻"}
                        </Button>
                      </div>
                    )}
                  </div>

                  {!sb?.signedIn &&
                    sb?.loggingIn &&
                    sb.loginUrl &&
                    /^https?:\/\//i.test(sb.loginUrl) && (
                      <DeviceLoginApprovalCard
                        loginUrl={sb.loginUrl}
                        loginCode={sb.loginCode}
                        copied={copiedLoginLink}
                        onCopy={(url) => void handleCopyLoginUrl(url)}
                      />
                    )}

                  {(sb?.error || (!sb?.signedIn && sb?.loginError)) && (
                    <p className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {sb.error || sb.loginError}
                    </p>
                  )}

                  <DialogFooter className="mt-1 items-center">
                    {sb?.connected && (
                      <Button
                        variant="outline"
                        className="mr-auto text-destructive hover:text-destructive"
                        onClick={() => {
                          balanceRefreshSeqRef.current += 1;
                          setRefreshingBalance(false);
                          void api("/api/sandbox/disconnect", { method: "POST" }).then(() => {
                            closeSandboxModal();
                            void loadState();
                          });
                        }}
                      >
                        Disconnect
                      </Button>
                    )}
                    {sb?.signedIn && isOutOfCredits && (
                      <Button
                        variant="default"
                        onClick={() => {
                          if (sb?.billingUrl && /^https?:\/\//i.test(sb.billingUrl)) {
                            window.open(sb.billingUrl, "_blank", "noopener,noreferrer");
                          }
                        }}
                      >
                        Add Credits ↗
                      </Button>
                    )}
                    {!sb?.signedIn && sb?.loggingIn ? (
                      <Button
                        variant="outline"
                        disabled={cancellingLogin}
                        onClick={() => void handleCancelDisposablLogin()}
                      >
                        {cancellingLogin ? "Cancelling…" : "Cancel"}
                      </Button>
                    ) : (
                      <Button variant="outline" onClick={closeSandboxModal}>
                        {sb?.connected ? "Done" : "Keep Using Web"}
                      </Button>
                    )}
                    {!sb?.connected && (
                      <Button
                        variant={isOutOfCredits ? "secondary" : "default"}
                        disabled={Boolean(
                          sb?.connecting || connectingSandbox || (!sb?.signedIn && sb?.loggingIn),
                        )}
                        onClick={() => void handleConnectSandbox()}
                      >
                        {!sb?.signedIn && sb?.loggingIn
                          ? "Waiting for approval…"
                          : sb?.connecting || connectingSandbox
                            ? isResuming
                              ? "Reconnecting…"
                              : "Connecting…"
                            : isOutOfCredits
                              ? "Recheck & Connect"
                              : !sb?.signedIn
                                ? "Sign in & Connect"
                                : isResuming
                                  ? "Resume Mobile Sandbox"
                                  : "Connect Mobile Sandbox"}
                      </Button>
                    )}
                  </DialogFooter>
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Local Disposabl CLI Sign-in Dialog (never boots or bills a mobile sandbox) */}
      <Dialog
        open={loginModalOpen && !sb?.localSandbox}
        onOpenChange={(open) => {
          if (open) setLoginModalOpen(true);
          else closeLoginModal();
        }}
      >
        <DialogContent className="sm:max-w-md">
          {(() => {
            const isSignedIn = Boolean(sb?.signedIn);
            const isLoggingIn = !isSignedIn && Boolean(sb?.loggingIn);
            const safeLoginUrl =
              sb?.loginUrl && /^https?:\/\//i.test(sb.loginUrl) ? sb.loginUrl : null;
            const effectiveLoginError = !isSignedIn
              ? localLoginError || sb?.loginError || null
              : null;
            const rawCredits =
              isSignedIn && typeof sb?.credits === "number" ? (sb.credits as number) : null;
            const creditsExhausted =
              isSignedIn && ((rawCredits !== null && rawCredits <= 0) || sb?.hasCredits === false);
            const creditDisplay =
              rawCredits !== null
                ? rawCredits > 0 && rawCredits < 1
                  ? "< 1 credit available"
                  : `${Math.floor(rawCredits).toLocaleString()} credits available`
                : null;
            const safeBillingUrl =
              sb?.billingUrl && /^https?:\/\//i.test(sb.billingUrl) ? sb.billingUrl : null;

            if (isSignedIn) {
              return (
                <>
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-emerald-500">
                        <CheckCircleIcon size={18} />
                      </span>
                      <span>Signed in to Disposabl</span>
                    </DialogTitle>
                    <DialogDescription>
                      The{" "}
                      <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[11px] text-foreground">
                        disposabl
                      </code>{" "}
                      CLI is now authenticated on this machine. Local Web stays free, and cloud
                      mobile simulators are ready whenever you connect.
                    </DialogDescription>
                  </DialogHeader>

                  <div className="flex items-center justify-between gap-2.5 rounded-xl border border-border bg-secondary/40 px-3.5 py-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={cn(
                          "h-2.5 w-2.5 shrink-0 rounded-full",
                          creditsExhausted || refreshingBalance ? "bg-amber-400" : "bg-emerald-500",
                        )}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <span className="truncate tabular-nums">
                            {refreshingBalance && rawCredits === null
                              ? "Checking credit balance…"
                              : creditsExhausted
                                ? "0 credits remaining"
                                : creditDisplay
                                  ? creditDisplay
                                  : sb?.balanceError
                                    ? "Could not load credits"
                                    : "Account connected"}
                          </span>
                          {sb?.plan && (
                            <Badge
                              variant="secondary"
                              className="px-1.5 py-0 text-[10px] capitalize"
                            >
                              {sb.plan}
                            </Badge>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          Disposabl CLI · {sb?.origin || "www.disposabl.dev"}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={refreshingBalance}
                        aria-label="Refresh credit balance"
                        data-tip="Refresh credit balance"
                        onClick={() => void refreshSandboxBalance(true)}
                        className="h-7 w-7 shrink-0 p-0 text-xs"
                      >
                        {refreshingBalance ? <Spinner size="sm" /> : "↻"}
                      </Button>
                    </div>
                  </div>

                  <DialogFooter className="mt-1 items-center">
                    <Button
                      variant={sb?.connected ? "default" : "outline"}
                      onClick={closeLoginModal}
                    >
                      Done
                    </Button>
                    {!sb?.connected && !creditsExhausted && (
                      <Button
                        variant="default"
                        onClick={() => {
                          pendingLiveRequestRef.current = null;
                          closeLoginModal();
                          setSandboxModalOpen(true);
                        }}
                      >
                        Connect Mobile Simulators
                      </Button>
                    )}
                    {creditsExhausted && safeBillingUrl && (
                      <Button
                        variant="default"
                        onClick={() => window.open(safeBillingUrl, "_blank", "noopener,noreferrer")}
                      >
                        Add Credits ↗
                      </Button>
                    )}
                  </DialogFooter>
                </>
              );
            }

            if (isLoggingIn) {
              return (
                <>
                  <DialogHeader>
                    <DialogTitle>Approve sign-in in your browser</DialogTitle>
                    <DialogDescription>
                      Verify the confirmation code in your browser to authenticate the{" "}
                      <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[11px] text-foreground">
                        disposabl
                      </code>{" "}
                      CLI on this machine.
                    </DialogDescription>
                  </DialogHeader>

                  {safeLoginUrl ? (
                    <DeviceLoginApprovalCard
                      loginUrl={safeLoginUrl}
                      loginCode={sb?.loginCode}
                      copied={copiedLoginLink}
                      onCopy={(url) => void handleCopyLoginUrl(url)}
                    />
                  ) : (
                    <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-secondary/40 p-4 text-xs text-muted-foreground">
                      <Spinner size="sm" className="h-3.5 w-3.5 shrink-0" />
                      <span>Waiting for browser approval…</span>
                    </div>
                  )}

                  <DialogFooter className="mt-1 items-center">
                    <Button
                      variant="outline"
                      disabled={cancellingLogin}
                      onClick={() => void handleCancelDisposablLogin()}
                    >
                      {cancellingLogin ? "Cancelling…" : "Cancel"}
                    </Button>
                  </DialogFooter>
                </>
              );
            }

            return (
              <>
                <DialogHeader>
                  <DialogTitle>Sign in to Disposabl</DialogTitle>
                  <DialogDescription>
                    Sign in once to authenticate the{" "}
                    <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[11px] text-foreground">
                      disposabl
                    </code>{" "}
                    CLI on this machine and unlock cloud mobile simulators.
                  </DialogDescription>
                </DialogHeader>

                <div className="flex items-center gap-2.5 rounded-xl border border-border bg-secondary/40 px-3.5 py-3">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-muted-foreground/50" />
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-foreground">
                      Disposabl CLI · {sb?.origin || "www.disposabl.dev"}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      Shared session for Canvas and terminal commands — does not start a sandbox
                    </div>
                  </div>
                </div>

                {effectiveLoginError && (
                  <p className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {effectiveLoginError}
                  </p>
                )}

                <DialogFooter className="mt-1 items-center">
                  <Button variant="outline" onClick={closeLoginModal}>
                    Cancel
                  </Button>
                  <Button
                    variant="default"
                    disabled={startingLogin}
                    onClick={() => void handleStartDisposablLogin({ openBrowser: true })}
                  >
                    {startingLogin ? (
                      <>
                        <Spinner size="sm" className="mr-1.5 h-3.5 w-3.5" />
                        <span>Starting…</span>
                      </>
                    ) : effectiveLoginError ? (
                      "Retry Sign in"
                    ) : (
                      "Sign in with Disposabl"
                    )}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {(() => {
        const bannerText = data?.syncError || data?.snapshot.warnings?.[0] || null;
        if (!bannerText || bannerText === dismissedError) return null;
        return (
          <div className="fixed inset-x-2 bottom-16 z-40 rounded-xl border border-destructive/40 bg-card/95 px-3.5 py-2.5 text-xs text-foreground shadow-lg backdrop-blur-md sm:right-auto sm:left-4 sm:bottom-20 sm:max-w-md">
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
        <div className="fixed top-15 left-1/2 z-50 max-w-[calc(100vw-24px)] -translate-x-1/2 truncate rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground shadow-lg sm:top-16 lg:top-[100px]">
          {toast}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<CanvasApp />);
