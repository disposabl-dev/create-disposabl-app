import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

let openLinkDelegate: ((url: string) => void | Promise<void>) | null = null;
export const setMcpOpenLinkDelegate = (fn: ((url: string) => void | Promise<void>) | null) => {
  openLinkDelegate = fn;
};
export const platform = "web" as const;

type SchemeSetting = "system" | "light" | "dark";

function readSystemDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

export function useUserScheme() {
  const [setting, setSetting] = useState<SchemeSetting>("system");
  const [systemDark, setSystemDark] = useState<boolean>(readSystemDark);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const value: "light" | "dark" =
    setting === "system" ? (systemDark ? "dark" : "light") : setting;

  const set = (next: string) => {
    if (next === "light" || next === "dark" || next === "system") {
      setSetting(next);
    }
  };

  return { setting, value, set };
}

export function useWindowSize() {
  const readSize = () => ({
    width: typeof window !== "undefined" ? window.innerWidth : 800,
    height: typeof window !== "undefined" ? window.innerHeight : 600,
  });
  const [size, setSize] = useState(readSize);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setSize(readSize());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return size;
}

export function useKeyboardValues() {
  return { height: 0, progress: 0, visible: 0 };
}

export function getURL(): string {
  return typeof window !== "undefined" ? window.location.origin : "http://localhost";
}

function readBrowserLocales(): Array<{ languageTag: string; textDirection: "ltr" | "rtl" }> {
  const tags =
    typeof navigator !== "undefined" && Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : typeof navigator !== "undefined" && navigator.language
        ? [navigator.language]
        : ["en-US"];
  return tags.map((tag) => ({
    languageTag: tag,
    textDirection: /^(ar|he|iw|fa|ur|ps|sd|ug|yi|dv|ckb)\b/i.test(tag) ? "rtl" : "ltr",
  }));
}

export function useLocales() {
  const [locales, setLocales] = useState(readBrowserLocales);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onChange = () => setLocales(readBrowserLocales());
    window.addEventListener("languagechange", onChange);
    return () => window.removeEventListener("languagechange", onChange);
  }, []);

  return locales;
}

export const One = {
  platform,
  Platform: { OS: platform },
  Storage: {
    getItem(key: string): string | null {
      try {
        return typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      try {
        if (typeof window !== "undefined") window.localStorage.setItem(key, value);
      } catch {
        /* iframe/storage permissions */
      }
    },
    removeItem(key: string): void {
      try {
        if (typeof window !== "undefined") window.localStorage.removeItem(key);
      } catch {
        /* iframe/storage permissions */
      }
    },
  },
  AppState: {
    subscribe(_listener: (state: string) => void) {
      return () => {};
    },
  },
  Network: {
    addStateListener(_listener: (state: { isConnected?: boolean }) => void) {
      return { remove: () => {} };
    },
  },
  Linking: {
    async open(url: string) {
      if (openLinkDelegate) {
        await openLinkDelegate(url);
        return;
      }
      if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
    },
  },
  Clipboard: {
    async setString(text: string) {
      try {
        await navigator.clipboard?.writeText(text);
      } catch {
        /* iframe permissions */
      }
    },
  },
};

export const usePathname = () => (typeof window !== "undefined" ? window.location.pathname : "/");
export const useRouter = () => ({
  push: (href: string) => {
    void One.Linking.open(href);
  },
  replace: (href: string) => {
    void One.Linking.open(href);
  },
  back: () => {},
});
export const Link = ({
  href,
  children,
  ...rest
}: {
  href: string;
  children?: ReactNode;
  [k: string]: unknown;
}) => (
  <a href={href} target="_blank" rel="noreferrer" {...rest}>
    {children}
  </a>
);
export const Input = ({
  onValueChange,
  onChange,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { onValueChange?: (v: string) => void }) => (
  <input
    {...rest}
    onChange={(e) => {
      onChange?.(e);
      onValueChange?.(e.target.value);
    }}
  />
);

export const Scroll = ({
  axis = "y",
  className,
  style,
  contentStyle,
  children,
}: {
  axis?: "x" | "y" | "both";
  showsHorizontalScrollIndicator?: boolean;
  showsVerticalScrollIndicator?: boolean;
  className?: string;
  style?: CSSProperties;
  contentStyle?: CSSProperties;
  children?: ReactNode;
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
  View: ({
    children,
    className,
    style,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
  }) => (
    <div className={className} style={style}>
      {children}
    </div>
  ),
};
export const Glass = ({
  children,
  style,
  className,
}: {
  children?: ReactNode;
  style?: CSSProperties;
  className?: string;
  variant?: string;
  fallback?: string;
}) => (
  <div className={className} style={style}>
    {children}
  </div>
);
export const View = SafeArea.View;
export const Text = ({
  children,
  className,
  style,
}: {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) => (
  <span className={className} style={style}>
    {children}
  </span>
);
export const Button = ({
  children,
  onPress,
  onClick,
  className,
  style,
  disabled,
}: {
  children?: ReactNode;
  onPress?: () => void;
  onClick?: () => void;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
}) => (
  <button
    type="button"
    disabled={disabled}
    className={className}
    style={style}
    onClick={onPress ?? onClick}
  >
    {children}
  </button>
);

const MenuCtx = createContext<{
  open: boolean;
  setOpen: (v: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}>({
  open: false,
  setOpen: () => {},
  triggerRef: { current: null },
});
const RadioCtx = createContext<{ value: string; onValueChange?: (v: string) => void }>({
  value: "",
});
const CheckedCtx = createContext<boolean>(false);

function MenuRoot({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <MenuCtx.Provider value={{ open, setOpen, triggerRef }}>
      <div ref={rootRef} className="relative inline-flex">
        {children}
      </div>
    </MenuCtx.Provider>
  );
}

function MenuPopup({
  children,
  className,
  style,
  align = "start",
  side = "bottom",
  sideOffset = 6,
}: {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  sideOffset?: number;
}) {
  const { open } = useContext(MenuCtx);
  const popupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !popupRef.current) return;
    const first = popupRef.current.querySelector<HTMLButtonElement>(
      '[role^="menuitem"]:not([disabled])',
    );
    first?.focus();
  }, [open]);

  if (!open) return null;

  const horizontal: CSSProperties =
    align === "end"
      ? { right: 0 }
      : align === "center"
        ? { left: "50%", transform: "translateX(-50%)" }
        : { left: 0 };

  const pos: CSSProperties = {
    position: "absolute",
    zIndex: 80,
    ...(side === "top"
      ? { bottom: `calc(100% + ${sideOffset}px)` }
      : { top: `calc(100% + ${sideOffset}px)` }),
    ...horizontal,
    ...style,
  };

  return (
    <div
      ref={popupRef}
      role="menu"
      className={className}
      style={pos}
      onKeyDown={(e) => {
        if (!popupRef.current) return;
        const items = Array.from(
          popupRef.current.querySelectorAll<HTMLButtonElement>(
            '[role^="menuitem"]:not([disabled])',
          ),
        );
        if (!items.length) return;
        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") {
          e.preventDefault();
          items[(idx + 1) % items.length]?.focus();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          items[(idx - 1 + items.length) % items.length]?.focus();
        } else if (e.key === "Home") {
          e.preventDefault();
          items[0]?.focus();
        } else if (e.key === "End") {
          e.preventDefault();
          items[items.length - 1]?.focus();
        }
      }}
    >
      {children}
    </div>
  );
}

export const Menu = {
  Root: MenuRoot,
  Trigger: ({ children, onClick, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) => {
    const { open, setOpen, triggerRef } = useContext(MenuCtx);
    return (
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        {...rest}
        onClick={(e) => {
          setOpen(!open);
          onClick?.(e);
        }}
      >
        {children}
      </button>
    );
  },
  Popup: MenuPopup,
  Group: ({ children }: { children?: ReactNode }) => <div role="group">{children}</div>,
  GroupLabel: ({
    children,
    className,
    style,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
  }) => (
    <div className={className} style={style}>
      {children}
    </div>
  ),
  Separator: ({ className, style }: { className?: string; style?: CSSProperties }) => (
    <div role="separator" className={className} style={style} />
  ),
  ItemIcon: ({ children }: { children?: ReactNode; ios?: unknown }) => <>{children}</>,
  Item: ({
    children,
    className,
    style,
    disabled,
    onClick,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
    disabled?: boolean;
    onClick?: () => void;
  }) => {
    const { setOpen, triggerRef } = useContext(MenuCtx);
    return (
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        className={className}
        style={style}
        onClick={() => {
          if (disabled) return;
          onClick?.();
          setOpen(false);
          triggerRef.current?.focus();
        }}
      >
        {children}
      </button>
    );
  },
  CheckboxItem: ({
    children,
    className,
    style,
    disabled,
    checked = false,
    closeOnClick = true,
    onCheckedChange,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
    disabled?: boolean;
    checked?: boolean;
    closeOnClick?: boolean;
    onCheckedChange?: (next: boolean) => void;
  }) => {
    const { setOpen, triggerRef } = useContext(MenuCtx);
    return (
      <CheckedCtx.Provider value={checked}>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={checked}
          disabled={disabled}
          className={className}
          style={style}
          onClick={() => {
            if (disabled) return;
            onCheckedChange?.(!checked);
            if (closeOnClick) {
              setOpen(false);
              triggerRef.current?.focus();
            }
          }}
        >
          {children}
        </button>
      </CheckedCtx.Provider>
    );
  },
  CheckboxItemIndicator: ({ children }: { children?: ReactNode }) =>
    useContext(CheckedCtx) ? <>{children}</> : null,
  RadioGroup: ({
    children,
    value,
    onValueChange,
  }: {
    children?: ReactNode;
    value: string;
    onValueChange?: (v: string) => void;
  }) => <RadioCtx.Provider value={{ value, onValueChange }}>{children}</RadioCtx.Provider>,
  RadioItem: ({
    children,
    className,
    style,
    disabled,
    value,
    closeOnClick = true,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
    disabled?: boolean;
    value: string;
    closeOnClick?: boolean;
  }) => {
    const { setOpen, triggerRef } = useContext(MenuCtx);
    const radio = useContext(RadioCtx);
    const checked = radio.value === value;
    return (
      <CheckedCtx.Provider value={checked}>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={checked}
          disabled={disabled}
          className={className}
          style={style}
          onClick={() => {
            if (disabled) return;
            radio.onValueChange?.(value);
            if (closeOnClick) {
              setOpen(false);
              triggerRef.current?.focus();
            }
          }}
        >
          {children}
        </button>
      </CheckedCtx.Provider>
    );
  },
  RadioItemIndicator: ({ children }: { children?: ReactNode }) =>
    useContext(CheckedCtx) ? <>{children}</> : null,
};
