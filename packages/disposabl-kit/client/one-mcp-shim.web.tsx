import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";

let openLinkDelegate: ((url: string) => void) | null = null;
export const setMcpOpenLinkDelegate = (fn: ((url: string) => void) | null) => { openLinkDelegate = fn; };
export const platform = "web" as const;

export const One = {
  platform,
  Platform: { OS: platform },
  Haptics: { selection: () => {}, impact: (_?: string) => {}, notification: (_?: string) => {} },
  Linking: {
    open: async (url: string) => {
      if (openLinkDelegate) openLinkDelegate(url);
      else if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
    },
  },
  Clipboard: {
    setString: async (value: string) => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
    },
  },
};

export const Input = ({ onValueChange, onChange, ...rest }: InputHTMLAttributes<HTMLInputElement> & { onValueChange?: (value: string) => void }) => (
  <input {...rest} onChange={(e) => { onValueChange?.(e.target.value); onChange?.(e); }} />
);

export const Scroll = ({
  axis = "y", className, style, contentStyle, children,
}: {
  axis?: "x" | "y" | "both"; showsHorizontalScrollIndicator?: boolean; showsVerticalScrollIndicator?: boolean;
  className?: string; style?: CSSProperties; contentStyle?: CSSProperties; children?: ReactNode;
}) => (
  <div
    className={[
      axis === "x" || axis === "both" ? "overflow-x-auto" : "overflow-x-hidden",
      axis === "y" || axis === "both" ? "overflow-y-auto" : "overflow-y-hidden",
      className,
    ]
      .filter(Boolean)
      .join(" ")}
    style={style}
  >
    {contentStyle ? <div style={contentStyle}>{children}</div> : children}
  </div>
);

export const SafeArea = {
  View: ({ children, className, style }: { children?: ReactNode; className?: string; style?: CSSProperties }) => (
    <div className={className} style={style}>{children}</div>
  ),
};
export const View = SafeArea.View;
export const Text = ({ children, className, style }: { children?: ReactNode; className?: string; style?: CSSProperties }) => (
  <span className={className} style={style}>{children}</span>
);
export const Button = ({
  children, onPress, onClick, className, style, disabled,
}: {
  children?: ReactNode; onPress?: () => void; onClick?: () => void; className?: string; style?: CSSProperties; disabled?: boolean;
}) => (
  <button type="button" disabled={disabled} className={className} style={style} onClick={onPress ?? onClick}>
    {children}
  </button>
);
