import { clsx, type ClassValue } from "clsx";
import type { JSX } from "one/jsx-runtime";
import { twMerge } from "tailwind-merge";

export type HostProps<Tag extends keyof JSX.IntrinsicElements> = JSX.IntrinsicElements[Tag];
export type PartClassName<State> = string | ((state: State) => string | undefined) | undefined;

export const OVERLAY_BACKDROP =
  "fixed inset-0 bg-[light-dark(rgba(16,26,50,0.4),rgba(1,7,22,0.68))] opacity-100 transition-opacity duration-150 ease-out starting:opacity-0 data-[closed]:opacity-0 motion-reduce:transition-none";
export const OVERLAY_TITLE =
  "m-0 text-lg leading-tight font-semibold tracking-tight text-card-foreground";
export const OVERLAY_DESC = "m-0 text-sm leading-relaxed text-muted-foreground";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export type CanvasTriggerKind = "dialog" | "sheet" | "tab" | "menu" | "collapsible";

export function canvasTriggerProps(kind: CanvasTriggerKind): {
  "data-canvas-trigger"?: CanvasTriggerKind;
} {
  return process.env.NODE_ENV !== "production" ? { "data-canvas-trigger": kind } : {};
}

export function partClassName<State>(
  base: string,
  className?: PartClassName<State>,
): string | ((state: State) => string) {
  return typeof className === "function"
    ? (state: State) => cn(base, className(state))
    : cn(base, className);
}
