import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type Dispatch,
  type FieldsetHTMLAttributes,
  type FormHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type LabelHTMLAttributes,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  type TextareaHTMLAttributes,
} from "react";

let openLinkDelegate: ((url: string) => void | Promise<void>) | null = null;
export const setMcpOpenLinkDelegate = (fn: ((url: string) => void | Promise<void>) | null) => {
  openLinkDelegate = fn;
};
export const platform = "web" as const;

type SchemeSetting = "system" | "light" | "dark";
export type ShimmedClassName<State = Record<string, unknown>> =
  string | ((state: State) => string | undefined) | undefined;

export function resolveCls<State = Record<string, unknown>>(
  className: ShimmedClassName<State>,
  state: State = {} as State,
): string | undefined {
  return typeof className === "function" ? className(state) : className;
}

type BoxProps = Omit<HTMLAttributes<HTMLDivElement>, "className"> & {
  children?: ReactNode;
  className?: ShimmedClassName;
  style?: CSSProperties;
};

const readMediaQuery = (query: string) =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(query).matches;

export function useUserScheme() {
  const [setting, setSetting] = useState<SchemeSetting>("system");
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    readMediaQuery("(prefers-color-scheme: dark)"),
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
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

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() =>
    readMediaQuery("(prefers-reduced-motion: reduce)"),
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    setReduced(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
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

class ShimOneError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}
class ShimPurchaseConnectionError extends ShimOneError {
  constructor(message = "Store unavailable", options?: ErrorOptions) {
    super("E_PURCHASE_CONNECTION", message, options);
  }
}
class ShimNotificationsPermissionError extends ShimOneError {
  constructor(message = "Notifications permission denied", options?: ErrorOptions) {
    super("E_NOTIFICATIONS_PERMISSION", message, options);
  }
}

export const One = {
  platform,
  Platform: { OS: platform },
  Error: ShimOneError,
  Purchases: {
    ConnectionError: ShimPurchaseConnectionError,
  },
  Notifications: {
    PermissionError: ShimNotificationsPermissionError,
  },
  Linking: {
    async open(url: string) {
      if (openLinkDelegate) return void (await openLinkDelegate(url));
      if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
    },
  },
  Clipboard: {
    async setString(text: string): Promise<boolean> {
      try {
        if (!navigator.clipboard?.writeText) return false;
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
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
  className,
  ...rest
}: {
  href: string;
  children?: ReactNode;
  className?: ShimmedClassName;
  [k: string]: unknown;
}) => (
  <a href={href} target="_blank" rel="noreferrer" className={resolveCls(className)} {...rest}>
    {children}
  </a>
);

const FieldCtx = createContext<{
  controlId: string;
  disabled: boolean;
  invalid: boolean;
} | null>(null);

export const Input = ({
  id,
  disabled,
  className,
  onValueChange,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "className"> & {
  onValueChange?: (v: string) => void;
  className?: ShimmedClassName;
}) => {
  const field = useContext(FieldCtx);
  const isDisabled = disabled ?? field?.disabled;
  return (
    <input
      id={id ?? field?.controlId}
      disabled={isDisabled}
      aria-invalid={rest["aria-invalid"] ?? (field?.invalid ? true : undefined)}
      className={resolveCls(className, {
        disabled: Boolean(isDisabled),
        invalid: Boolean(field?.invalid),
      })}
      {...rest}
      onChange={(e) => {
        onChange?.(e);
        onValueChange?.(e.target.value);
      }}
    />
  );
};

export const TextArea = ({
  id,
  disabled,
  className,
  onValueChange,
  onChange,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className"> & {
  onValueChange?: (v: string) => void;
  className?: ShimmedClassName;
}) => {
  const field = useContext(FieldCtx);
  const isDisabled = disabled ?? field?.disabled;
  return (
    <textarea
      id={id ?? field?.controlId}
      disabled={isDisabled}
      aria-invalid={rest["aria-invalid"] ?? (field?.invalid ? true : undefined)}
      className={resolveCls(className, {
        disabled: Boolean(isDisabled),
        invalid: Boolean(field?.invalid),
      })}
      {...rest}
      onChange={(e) => {
        onChange?.(e);
        onValueChange?.(e.target.value);
      }}
    />
  );
};

export const Scroll = ({
  axis = "y",
  className,
  style,
  contentStyle,
  children,
  showsHorizontalScrollIndicator: _sh,
  showsVerticalScrollIndicator: _sv,
  ...rest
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
      resolveCls(className),
    ]
      .filter(Boolean)
      .join(" ")}
    style={style}
    {...rest}
  >
    {contentStyle ? <div style={contentStyle}>{children}</div> : children}
  </div>
);

const DivBox = ({ children, className, style, ...rest }: BoxProps) => (
  <div className={resolveCls(className)} style={style} {...rest}>
    {children}
  </div>
);

export const SafeArea = { View: DivBox };

export const Glass = ({
  children,
  style,
  className,
  variant: _variant,
  fallback: _fallback,
  ...rest
}: BoxProps & { variant?: string; fallback?: string }) => (
  <div className={resolveCls(className)} style={style} {...rest}>
    {children}
  </div>
);

export const View = DivBox;

export const Text = ({
  children,
  className,
  style,
  ...rest
}: Omit<HTMLAttributes<HTMLSpanElement>, "className"> & { className?: ShimmedClassName }) => (
  <span className={resolveCls(className)} style={style} {...rest}>
    {children}
  </span>
);

export const Button = ({
  children,
  onPress,
  onClick,
  className,
  type = "button",
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
  onPress?: () => void;
  className?: ShimmedClassName;
}) => (
  <button
    type={type}
    className={resolveCls(className, { disabled: Boolean(rest.disabled) })}
    {...rest}
    onClick={(e) => {
      onPress?.();
      onClick?.(e);
    }}
  >
    {children}
  </button>
);

export const Spinner = ({
  size = "regular",
  color,
  className,
  "aria-label": ariaLabel = "Loading",
  ...rest
}: Omit<HTMLAttributes<HTMLSpanElement>, "className"> & {
  size?: "small" | "regular" | "large";
  color?: string;
  className?: ShimmedClassName;
}) => {
  const px = size === "large" ? 32 : size === "small" ? 14 : 18;
  return (
    <span role="progressbar" aria-label={ariaLabel} className={resolveCls(className)} {...rest}>
      <svg
        width={px}
        height={px}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="animate-spin motion-reduce:animate-none"
      >
        <circle
          cx="12"
          cy="12"
          r="9"
          stroke="currentColor"
          strokeOpacity="0.22"
          strokeWidth="2.5"
        />
        <path
          d="M12 3a9 9 0 0 1 9 9"
          stroke={color ?? "currentColor"}
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
};

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      !el.hidden && !el.closest("[hidden],[inert]") && el.getAttribute("aria-hidden") !== "true",
  );
}

const openLayerStack: symbol[] = [];
function isTopmostLayer(id: symbol): boolean {
  return openLayerStack.length === 0 || openLayerStack[openLayerStack.length - 1] === id;
}
function pushOpenLayer(id: symbol): () => void {
  openLayerStack.push(id);
  return () => {
    const idx = openLayerStack.lastIndexOf(id);
    if (idx >= 0) openLayerStack.splice(idx, 1);
  };
}

function createOverlayShim(role: "dialog" | "alertdialog") {
  const Ctx = createContext<{
    open: boolean;
    setOpen: (next: boolean) => void;
    canDismiss: boolean;
    defaultTitleId: string;
    defaultDescriptionId: string;
    titleId?: string;
    descriptionId?: string;
    setTitleId: Dispatch<SetStateAction<string | undefined>>;
    setDescriptionId: Dispatch<SetStateAction<string | undefined>>;
  }>({
    open: false,
    setOpen: () => {},
    canDismiss: role === "dialog",
    defaultTitleId: "",
    defaultDescriptionId: "",
    setTitleId: () => {},
    setDescriptionId: () => {},
  });

  function Root({
    open: controlled,
    defaultOpen = false,
    onOpenChange,
    dismissible,
    children,
  }: {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
    presentation?: string;
    snapPoints?: unknown;
    dismissible?: boolean;
    modal?: boolean;
    children?: ReactNode;
  }) {
    const [uncontrolled, setUncontrolled] = useState(defaultOpen);
    const open = controlled ?? uncontrolled;
    const defaultTitleId = useId();
    const defaultDescriptionId = useId();
    const [titleId, setTitleId] = useState<string | undefined>(undefined);
    const [descriptionId, setDescriptionId] = useState<string | undefined>(undefined);
    const canDismiss = dismissible ?? role === "dialog";
    const setOpen = (next: boolean) => {
      if (controlled === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    };
    return (
      <Ctx.Provider
        value={{
          open,
          setOpen,
          canDismiss,
          defaultTitleId,
          defaultDescriptionId,
          titleId,
          descriptionId,
          setTitleId,
          setDescriptionId,
        }}
      >
        {children}
      </Ctx.Provider>
    );
  }

  function Trigger({
    children,
    className,
    onClick,
    ...rest
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
    className?: ShimmedClassName;
  }) {
    const { open, setOpen } = useContext(Ctx);
    return (
      <button
        type="button"
        className={resolveCls(className, { open })}
        {...rest}
        onClick={(e) => {
          setOpen(true);
          onClick?.(e);
        }}
      >
        {children}
      </button>
    );
  }

  function Viewport({
    children,
    className,
    style,
    keepMounted,
    ...rest
  }: BoxProps & { keepMounted?: boolean }) {
    const { open } = useContext(Ctx);
    if (!open && !keepMounted) return null;
    return (
      <div
        hidden={!open}
        data-closed={!open ? "" : undefined}
        className={resolveCls(className, { open })}
        style={!open ? { display: "none", ...style } : style}
        {...rest}
      >
        {children}
      </div>
    );
  }

  function Backdrop({ className, onClick, ...rest }: BoxProps) {
    const { open, setOpen, canDismiss } = useContext(Ctx);
    return (
      <div
        data-closed={!open ? "" : undefined}
        className={resolveCls(className, { open })}
        {...rest}
        onClick={(e) => {
          onClick?.(e);
          if (canDismiss) setOpen(false);
        }}
      />
    );
  }

  function Popup({
    children,
    className,
    onKeyDown,
    tabIndex = -1,
    "aria-labelledby": ariaLabelledBy,
    "aria-describedby": ariaDescribedBy,
    keepMounted: _keepMounted,
    snapPoints: _snapPoints,
    ...rest
  }: BoxProps & { keepMounted?: boolean; snapPoints?: unknown }) {
    const { open, setOpen, canDismiss, titleId, descriptionId } = useContext(Ctx);
    const popupRef = useRef<HTMLDivElement>(null);
    const setOpenRef = useRef(setOpen);
    const canDismissRef = useRef(canDismiss);
    setOpenRef.current = setOpen;
    canDismissRef.current = canDismiss;

    useEffect(() => {
      if (!open || typeof document === "undefined") return;
      const popup = popupRef.current;
      if (!popup) return;
      const layerId = Symbol(role);
      const popLayer = pushOpenLayer(layerId);
      const previouslyFocused =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!popup.contains(document.activeElement)) {
        const focusables = getFocusableElements(popup);
        (focusables[0] ?? popup).focus();
      }

      const onDocumentKeyDown = (e: KeyboardEvent) => {
        if (!isTopmostLayer(layerId)) return;
        if (e.key === "Escape") {
          if (canDismissRef.current && !e.defaultPrevented) {
            e.preventDefault();
            setOpenRef.current(false);
          }
          return;
        }
        if (e.key !== "Tab") return;
        const focusables = getFocusableElements(popup);
        if (focusables.length === 0) {
          e.preventDefault();
          popup.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || active === popup || !popup.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !popup.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      };

      document.addEventListener("keydown", onDocumentKeyDown);
      return () => {
        popLayer();
        document.removeEventListener("keydown", onDocumentKeyDown);
        if (previouslyFocused && previouslyFocused.isConnected) {
          previouslyFocused.focus();
        }
      };
    }, [open]);

    return (
      <div
        ref={popupRef}
        role={role}
        aria-modal="true"
        aria-labelledby={ariaLabelledBy ?? titleId}
        aria-describedby={ariaDescribedBy ?? descriptionId}
        tabIndex={tabIndex}
        data-closed={!open ? "" : undefined}
        className={resolveCls(className, { open })}
        {...rest}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    );
  }

  function Title({
    id,
    children,
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLHeadingElement>, "className"> & { className?: ShimmedClassName }) {
    const { defaultTitleId, setTitleId } = useContext(Ctx);
    const resolvedId = id ?? defaultTitleId;
    useEffect(() => {
      setTitleId(resolvedId);
      return () => setTitleId((current) => (current === resolvedId ? undefined : current));
    }, [resolvedId, setTitleId]);
    return (
      <h2 id={resolvedId} className={resolveCls(className)} {...rest}>
        {children}
      </h2>
    );
  }

  function Description({
    id,
    children,
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLParagraphElement>, "className"> & { className?: ShimmedClassName }) {
    const { defaultDescriptionId, setDescriptionId } = useContext(Ctx);
    const resolvedId = id ?? defaultDescriptionId;
    useEffect(() => {
      setDescriptionId(resolvedId);
      return () => setDescriptionId((current) => (current === resolvedId ? undefined : current));
    }, [resolvedId, setDescriptionId]);
    return (
      <p id={resolvedId} className={resolveCls(className)} {...rest}>
        {children}
      </p>
    );
  }

  function Close({
    children,
    className,
    onClick,
    cancel: _cancel,
    destructive: _destructive,
    ...rest
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
    className?: ShimmedClassName;
    cancel?: boolean;
    destructive?: boolean;
  }) {
    const { setOpen } = useContext(Ctx);
    return (
      <button
        type="button"
        className={resolveCls(className)}
        {...rest}
        onClick={(e) => {
          let prevented = false;
          const ev = Object.assign(e, {
            preventOneHandler: () => {
              prevented = true;
            },
          });
          onClick?.(ev);
          if (!prevented) setOpen(false);
        }}
      >
        {children}
      </button>
    );
  }

  return { Root, Trigger, Viewport, Backdrop, Popup, Title, Description, Close };
}

export const Dialog = {
  ...createOverlayShim("dialog"),
  useDialogPresentation: () => "card" as const,
  useDialogScrollIntoView: () => () => {},
};

export const AlertDialog = createOverlayShim("alertdialog");
export const Sheet = createOverlayShim("dialog");

const CollapsibleCtx = createContext<{ open: boolean; setOpen: (v: boolean) => void }>({
  open: false,
  setOpen: () => {},
});

export const Collapsible = {
  Root: ({
    open: controlled,
    defaultOpen = false,
    onOpenChange,
    disabled,
    className,
    children,
    ...rest
  }: BoxProps & {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
    disabled?: boolean;
  }) => {
    const [uncontrolled, setUncontrolled] = useState(defaultOpen);
    const open = controlled ?? uncontrolled;
    const setOpen = (next: boolean) => {
      if (disabled) return;
      if (controlled === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    };
    return (
      <CollapsibleCtx.Provider value={{ open, setOpen }}>
        <div
          data-open={open ? "" : undefined}
          data-closed={!open ? "" : undefined}
          data-disabled={disabled ? "" : undefined}
          className={resolveCls(className, { open, disabled: Boolean(disabled) })}
          {...rest}
        >
          {children}
        </div>
      </CollapsibleCtx.Provider>
    );
  },
  Trigger: ({
    children,
    className,
    onClick,
    ...rest
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
    className?: ShimmedClassName;
  }) => {
    const { open, setOpen } = useContext(CollapsibleCtx);
    return (
      <button
        type="button"
        aria-expanded={open}
        data-panel-open={open ? "" : undefined}
        className={resolveCls(className, { open })}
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
  Panel: ({ children, className, keepMounted, ...rest }: BoxProps & { keepMounted?: boolean }) => {
    const { open } = useContext(CollapsibleCtx);
    if (!open && !keepMounted) return null;
    return (
      <div
        hidden={!open}
        data-open={open ? "" : undefined}
        data-closed={!open ? "" : undefined}
        className={resolveCls(className, { open })}
        {...rest}
      >
        {children}
      </div>
    );
  },
};

export const Field = {
  Root: ({
    children,
    className,
    name: _name,
    disabled,
    invalid,
    ...rest
  }: BoxProps & { name?: string; disabled?: boolean; invalid?: boolean }) => {
    const controlId = useId();
    return (
      <FieldCtx.Provider
        value={{ controlId, disabled: Boolean(disabled), invalid: Boolean(invalid) }}
      >
        <div
          data-disabled={disabled ? "" : undefined}
          data-invalid={invalid ? "" : undefined}
          className={resolveCls(className, {
            disabled: Boolean(disabled),
            invalid: Boolean(invalid),
          })}
          {...rest}
        >
          {children}
        </div>
      </FieldCtx.Provider>
    );
  },
  Label: ({
    children,
    className,
    htmlFor,
    ...rest
  }: Omit<LabelHTMLAttributes<HTMLLabelElement>, "className"> & {
    className?: ShimmedClassName;
  }) => {
    const field = useContext(FieldCtx);
    return (
      <label
        htmlFor={htmlFor ?? field?.controlId}
        data-disabled={field?.disabled ? "" : undefined}
        className={resolveCls(className, { disabled: Boolean(field?.disabled) })}
        {...rest}
      >
        {children}
      </label>
    );
  },
  Description: ({
    children,
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLParagraphElement>, "className"> & {
    className?: ShimmedClassName;
  }) => (
    <p className={resolveCls(className)} {...rest}>
      {children}
    </p>
  ),
  Error: ({
    children,
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLParagraphElement>, "className"> & {
    className?: ShimmedClassName;
  }) => (
    <p role="alert" className={resolveCls(className)} {...rest}>
      {children}
    </p>
  ),
};

export const Fieldset = {
  Root: ({
    children,
    className,
    ...rest
  }: Omit<FieldsetHTMLAttributes<HTMLFieldSetElement>, "className"> & {
    className?: ShimmedClassName;
  }) => (
    <fieldset className={resolveCls(className)} {...rest}>
      {children}
    </fieldset>
  ),
  Legend: ({
    children,
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLLegendElement>, "className"> & { className?: ShimmedClassName }) => (
    <legend className={resolveCls(className)} {...rest}>
      {children}
    </legend>
  ),
};

export const Form = {
  Root: <Values extends Record<string, unknown> = Record<string, unknown>>({
    children,
    className,
    onFormSubmit,
    onSubmit,
    errors: _errors,
    ...rest
  }: Omit<FormHTMLAttributes<HTMLFormElement>, "className"> & {
    className?: ShimmedClassName;
    onFormSubmit?: (values: Values) => void;
    errors?: Record<string, unknown>;
  }) => (
    <form
      className={resolveCls(className)}
      {...rest}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.(e);
        onFormSubmit?.({} as Values);
      }}
    >
      {children}
    </form>
  ),
  Submit: ({
    children,
    className,
    ...rest
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
    className?: ShimmedClassName;
  }) => (
    <button type="submit" className={resolveCls(className)} {...rest}>
      {children}
    </button>
  ),
};

const SwitchCtx = createContext<boolean>(false);

export const Switch = {
  Root: ({
    checked: controlled,
    defaultChecked = false,
    onCheckedChange,
    disabled,
    className,
    children,
    onClick,
    ...rest
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
    checked?: boolean;
    defaultChecked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    className?: ShimmedClassName;
  }) => {
    const [uncontrolled, setUncontrolled] = useState(defaultChecked);
    const checked = controlled ?? uncontrolled;
    return (
      <SwitchCtx.Provider value={checked}>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          disabled={disabled}
          data-checked={checked ? "" : undefined}
          className={resolveCls(className, { checked, disabled: Boolean(disabled) })}
          {...rest}
          onClick={(e) => {
            if (disabled) return;
            const next = !checked;
            if (controlled === undefined) setUncontrolled(next);
            onCheckedChange?.(next);
            onClick?.(e);
          }}
        >
          {children}
        </button>
      </SwitchCtx.Provider>
    );
  },
  Thumb: ({
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLSpanElement>, "className"> & { className?: ShimmedClassName }) => {
    const checked = useContext(SwitchCtx);
    return (
      <span
        data-checked={checked ? "" : undefined}
        className={resolveCls(className, { checked })}
        {...rest}
      />
    );
  },
};

const ToggleGroupCtx = createContext<{
  values: string[];
  toggle: (value: string) => void;
  disabled?: boolean;
} | null>(null);

export const ToggleGroup = ({
  value: controlled,
  defaultValue = [],
  onValueChange,
  multiple = false,
  orientation = "horizontal",
  disabled,
  loopFocus: _loopFocus,
  className,
  children,
  ...rest
}: BoxProps & {
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[]) => void;
  multiple?: boolean;
  orientation?: "horizontal" | "vertical";
  disabled?: boolean;
  loopFocus?: boolean;
}) => {
  const [uncontrolled, setUncontrolled] = useState<string[]>(defaultValue);
  const values = controlled ?? uncontrolled;
  const toggle = (item: string) => {
    if (disabled) return;
    const has = values.includes(item);
    const next = multiple
      ? has
        ? values.filter((v) => v !== item)
        : [...values, item]
      : has
        ? []
        : [item];
    if (controlled === undefined) setUncontrolled(next);
    onValueChange?.(next);
  };
  return (
    <ToggleGroupCtx.Provider value={{ values, toggle, disabled }}>
      <div
        role="group"
        data-orientation={orientation}
        data-disabled={disabled ? "" : undefined}
        className={resolveCls(className, { orientation, disabled: Boolean(disabled) })}
        {...rest}
      >
        {children}
      </div>
    </ToggleGroupCtx.Provider>
  );
};

export const Toggle = ({
  pressed: controlled,
  defaultPressed = false,
  onPressedChange,
  value,
  disabled,
  className,
  children,
  onClick,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "value"> & {
  pressed?: boolean;
  defaultPressed?: boolean;
  onPressedChange?: (pressed: boolean) => void;
  value?: string;
  className?: ShimmedClassName;
}) => {
  const group = useContext(ToggleGroupCtx);
  const isDisabled = Boolean(disabled || group?.disabled);
  const [uncontrolled, setUncontrolled] = useState(defaultPressed);
  const pressed =
    group && value !== undefined ? group.values.includes(value) : (controlled ?? uncontrolled);
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={isDisabled}
      data-pressed={pressed ? "" : undefined}
      data-disabled={isDisabled ? "" : undefined}
      className={resolveCls(className, { pressed, disabled: isDisabled })}
      {...rest}
      onClick={(e) => {
        if (isDisabled) return;
        if (group && value !== undefined) {
          group.toggle(value);
        } else {
          const next = !pressed;
          if (controlled === undefined) setUncontrolled(next);
          onPressedChange?.(next);
        }
        onClick?.(e);
      }}
    >
      {children}
    </button>
  );
};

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
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const layerId = Symbol("menu");
    const popLayer = pushOpenLayer(layerId);
    const onDown = (e: MouseEvent) => {
      if (isTopmostLayer(layerId) && rootRef.current && !rootRef.current.contains(e.target as Node))
        setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopmostLayer(layerId) && !e.defaultPrevented) {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      popLayer();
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
  ...rest
}: BoxProps & {
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "inline-start" | "inline-end";
  sideOffset?: number;
}) {
  const { open } = useContext(MenuCtx);
  const popupRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) {
      popupRef.current
        ?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not([disabled])')
        ?.focus();
    }
  }, [open]);
  if (!open) return null;
  const isInline = side === "inline-start" || side === "inline-end";
  const sidePos: CSSProperties =
    side === "top"
      ? { bottom: `calc(100% + ${sideOffset}px)` }
      : side === "inline-start"
        ? { insetInlineEnd: `calc(100% + ${sideOffset}px)` }
        : side === "inline-end"
          ? { insetInlineStart: `calc(100% + ${sideOffset}px)` }
          : { top: `calc(100% + ${sideOffset}px)` };
  const alignPos: CSSProperties = isInline
    ? align === "end"
      ? { bottom: 0 }
      : align === "center"
        ? { top: "50%", transform: "translateY(-50%)" }
        : { top: 0 }
    : align === "end"
      ? { insetInlineEnd: 0 }
      : align === "center"
        ? { left: "50%", transform: "translateX(-50%)" }
        : { insetInlineStart: 0 };
  const pos: CSSProperties = {
    position: "absolute",
    zIndex: 80,
    ...sidePos,
    ...alignPos,
    ...style,
  };
  return (
    <div
      ref={popupRef}
      role="menu"
      data-side={side}
      data-align={align}
      className={resolveCls(className, { open, side, align })}
      style={pos}
      {...rest}
      onKeyDown={(e) => {
        rest.onKeyDown?.(e);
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
  destructive,
  className,
  style,
  onAction,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "role" | "onClick"> & {
  role: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  checked?: boolean;
  closeOnClick?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  className?: ShimmedClassName;
  onAction?: () => void;
}) {
  const { setOpen, triggerRef } = useContext(MenuCtx);
  const btn = (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      disabled={disabled}
      data-disabled={disabled ? "" : undefined}
      data-destructive={destructive ? "" : undefined}
      className={resolveCls(className, { disabled: Boolean(disabled), checked })}
      style={style}
      {...rest}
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

const CheckedIndicator = ({
  children,
  className,
  ...rest
}: Omit<HTMLAttributes<HTMLSpanElement>, "className"> & { className?: ShimmedClassName }) =>
  useContext(CheckedCtx) ? (
    <span className={resolveCls(className)} {...rest}>
      {children}
    </span>
  ) : null;

export const Menu = {
  Root: MenuRoot,
  SubmenuRoot: MenuRoot,
  Trigger: ({
    children,
    className,
    onClick,
    ...rest
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
    className?: ShimmedClassName;
  }) => {
    const { open, setOpen, triggerRef } = useContext(MenuCtx);
    return (
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        className={resolveCls(className, { open })}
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
  SubmenuTrigger: ({
    children,
    className,
    onClick,
    ...rest
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
    className?: ShimmedClassName;
  }) => {
    const { open, setOpen, triggerRef } = useContext(MenuCtx);
    return (
      <button
        ref={triggerRef}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={resolveCls(className, { open })}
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
  Group: ({ children, className, ...rest }: BoxProps) => (
    <div role="group" className={resolveCls(className)} {...rest}>
      {children}
    </div>
  ),
  GroupLabel: DivBox,
  Separator: ({ className, style, ...rest }: BoxProps) => (
    <div role="separator" className={resolveCls(className)} style={style} {...rest} />
  ),
  Arrow: ({
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLSpanElement>, "className"> & { className?: ShimmedClassName }) => (
    <span aria-hidden="true" className={resolveCls(className)} {...rest} />
  ),
  ItemIcon: ({
    children,
    className,
    ios: _ios,
    ...rest
  }: Omit<HTMLAttributes<HTMLSpanElement>, "className"> & {
    className?: ShimmedClassName;
    ios?: unknown;
  }) => (
    <span className={resolveCls(className)} {...rest}>
      {children}
    </span>
  ),
  ItemSubtitle: ({
    children,
    className,
    ...rest
  }: Omit<HTMLAttributes<HTMLSpanElement>, "className"> & { className?: ShimmedClassName }) => (
    <span className={resolveCls(className)} {...rest}>
      {children}
    </span>
  ),
  Item: ({
    onClick,
    ...p
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "role" | "onClick"> & {
    className?: ShimmedClassName;
    disabled?: boolean;
    destructive?: boolean;
    closeOnClick?: boolean;
    onClick?: () => void;
  }) => <MenuItemBtn role="menuitem" onAction={onClick} {...p} />,
  CheckboxItem: ({
    checked = false,
    onCheckedChange,
    ...p
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "role" | "onClick"> & {
    className?: ShimmedClassName;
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
  }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "role" | "onClick" | "value"> & {
    className?: ShimmedClassName;
    disabled?: boolean;
    value: string;
    closeOnClick?: boolean;
  }) => {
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
