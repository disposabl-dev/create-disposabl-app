export type CanvasFlowRecorderOptions = {
  flowId?: string;
  flowName?: string;
  appId?: string | null;
  cwd?: string;
  canvasUrl?: string | null;
  target?: "web-desktop" | "web-mobile" | "ios" | "ios-duo" | "android";
  theme?: "light" | "dark";
  orientation?: "portrait" | "landscape" | "closed" | "book" | "laptop";
  sessionId?: string;
  source?: string;
  resetOnStart?: boolean;
  bestEffort?: boolean;
  offlineFallback?: boolean;
};

export type CanvasStepOptions = {
  stepId?: string;
  stateLabel?: string;
  route?: string;
  target?: CanvasFlowRecorderOptions["target"];
  theme?: CanvasFlowRecorderOptions["theme"];
  orientation?: CanvasFlowRecorderOptions["orientation"];
  sessionId?: string;
  fullPage?: boolean;
  resetFlow?: boolean;
};

export type CanvasBufferStepMeta = CanvasStepOptions & {
  label?: string;
  dpr?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  contentWidth?: number;
  contentHeight?: number;
  scrollable?: boolean;
  nodes?: unknown[];
};

export type CanvasStepResult =
  { ok: true; transport: "http" | "store"; flow: unknown } | { ok: false; error: string };

export type PlaywrightLikePage = {
  screenshot(options?: {
    type?: "png" | "jpeg";
    fullPage?: boolean;
    animations?: "disabled" | "allow";
  }): Promise<Buffer>;
  url(): string;
  viewportSize?: () => { width: number; height: number } | null;
  evaluate<R>(fn: string | ((...args: never[]) => R)): Promise<R>;
};

export type CanvasFlowRecorder = {
  flowId: string;
  flowName: string;
  capture(
    page: PlaywrightLikePage,
    label?: string,
    stepOpts?: CanvasStepOptions,
  ): Promise<CanvasStepResult>;
  captureBuffer(
    pngBuffer: Buffer | Uint8Array,
    meta?: CanvasBufferStepMeta,
  ): Promise<CanvasStepResult>;
  reset(): Promise<{ ok: boolean; error?: string }>;
  getSteps(): Array<{ stepId: string; label: string; route: string }>;
};

export function discoverCanvasUrl(opts?: {
  canvasUrl?: string | null;
  appId?: string | null;
  cwd?: string;
}): string | null;

export function createCanvasFlowRecorder(opts?: CanvasFlowRecorderOptions): CanvasFlowRecorder;

export function captureCanvasStep(
  page: PlaywrightLikePage,
  opts?: CanvasFlowRecorderOptions & CanvasStepOptions & { label?: string },
): Promise<CanvasStepResult>;
