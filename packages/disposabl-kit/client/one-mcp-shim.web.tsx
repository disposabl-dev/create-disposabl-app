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
type BoxProps = { children?: ReactNode; className?: string; style?: CSSProperties };
const readSystemDark = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-color-scheme: dark)").matches;

export function useUserScheme() {
  const [setting, setSetting] = useState<SchemeSetting>("system"),
    [systemDark, setSystemDark] = useState<boolean>(readSystemDark);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)"),
      onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return {
    setting,
    value: (setting === "system" ? (systemDark ? "dark" : "light") : setting) as "light" | "dark",
    set: (next: string) => {
      if (next === "light" || next === "dark" || next === "system") setSetting(next);
    },
  };
}

export function useWindowSize() {
  const read = () => ({
    width: typeof window !== "undefined" ? window.innerWidth : 800,
    height: typeof window !== "undefined" ? window.innerHeight : 600,
  });
  const [size, setSize] = useState(read);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setSize(read());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

export const useKeyboardValues = () => ({ height: 0, progress: 0, visible: 0 });
export const One = {
  platform,
  Platform: { OS: platform },
  Linking: {
    async open(url: string) {
      if (openLinkDelegate) return void (await openLinkDelegate(url));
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
}: BoxProps & {
  axis?: "x" | "y" | "both";
  showsHorizontalScrollIndicator?: boolean;
  showsVerticalScrollIndicator?: boolean;
  contentStyle?: CSSProperties;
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

const DivBox = ({ children, className, style }: BoxProps) => (
  <div className={className} style={style}>
    {children}
  </div>
);
export const SafeArea = { View: DivBox };
export const Glass = ({
  children,
  style,
  className,
}: BoxProps & { variant?: string; fallback?: string }) => (
  <div className={className} style={style}>
    {children}
  </div>
);
export const View = DivBox;
export const Text = ({ children, className, style }: BoxProps) => (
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
}: BoxProps & { onPress?: () => void; onClick?: () => void; disabled?: boolean }) => (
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
}>({ open: false, setOpen: () => {}, triggerRef: { current: null } });
const RadioCtx = createContext<{ value: string; onValueChange?: (v: string) => void }>({
  value: "",
});
const CheckedCtx = createContext<boolean>(false);

function MenuRoot({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false),
    rootRef = useRef<HTMLDivElement>(null),
    triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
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
}: BoxProps & {
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  sideOffset?: number;
}) {
  const { open } = useContext(MenuCtx),
    popupRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open)
      popupRef.current
        ?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not([disabled])')
        ?.focus();
  }, [open]);
  if (!open) return null;
  const horiz: CSSProperties =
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
    ...horiz,
    ...style,
  };
  return (
    <div
      ref={popupRef}
      role="menu"
      className={className}
      style={pos}
      onKeyDown={(e) => {
        const items = Array.from(
          popupRef.current?.querySelectorAll<HTMLButtonElement>(
            '[role^="menuitem"]:not([disabled])',
          ) ?? [],
        );
        if (!items.length) return;
        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          e.key === "ArrowDown"
            ? (idx + 1) % items.length
            : e.key === "ArrowUp"
              ? (idx - 1 + items.length) % items.length
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? items.length - 1
                  : -1;
        if (next >= 0) {
          e.preventDefault();
          items[next]?.focus();
        }
      }}
    >
      {children}
    </div>
  );
}

function MenuItemBtn({
  role,
  checked,
  closeOnClick = true,
  disabled,
  className,
  style,
  onAction,
  children,
}: BoxProps & {
  role: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  checked?: boolean;
  closeOnClick?: boolean;
  disabled?: boolean;
  onAction?: () => void;
}) {
  const { setOpen, triggerRef } = useContext(MenuCtx);
  const btn = (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      disabled={disabled}
      className={className}
      style={style}
      onClick={() => {
        if (disabled) return;
        onAction?.();
        if (closeOnClick) {
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      {children}
    </button>
  );
  return checked === undefined ? (
    btn
  ) : (
    <CheckedCtx.Provider value={checked}>{btn}</CheckedCtx.Provider>
  );
}

const CheckedIndicator = ({ children }: { children?: ReactNode }) =>
  useContext(CheckedCtx) ? <>{children}</> : null;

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
  GroupLabel: DivBox,
  Separator: ({ className, style }: Pick<BoxProps, "className" | "style">) => (
    <div role="separator" className={className} style={style} />
  ),
  ItemIcon: ({ children }: { children?: ReactNode; ios?: unknown }) => <>{children}</>,
  Item: ({ onClick, ...p }: BoxProps & { disabled?: boolean; onClick?: () => void }) => (
    <MenuItemBtn role="menuitem" onAction={onClick} {...p} />
  ),
  CheckboxItem: ({
    checked = false,
    onCheckedChange,
    ...p
  }: BoxProps & {
    disabled?: boolean;
    checked?: boolean;
    closeOnClick?: boolean;
    onCheckedChange?: (next: boolean) => void;
  }) => (
    <MenuItemBtn
      role="menuitemcheckbox"
      checked={checked}
      onAction={() => onCheckedChange?.(!checked)}
      {...p}
    />
  ),
  CheckboxItemIndicator: CheckedIndicator,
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
    value,
    ...p
  }: BoxProps & { disabled?: boolean; value: string; closeOnClick?: boolean }) => {
    const radio = useContext(RadioCtx);
    return (
      <MenuItemBtn
        role="menuitemradio"
        checked={radio.value === value}
        onAction={() => radio.onValueChange?.(value)}
        {...p}
      />
    );
  },
  RadioItemIndicator: CheckedIndicator,
};
