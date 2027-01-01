import { Fragment, useEffect, useRef, type ClipboardEvent, type KeyboardEvent } from "react";

export const DEVICE_CODE_LENGTH = 8;

const DEVICE_CODE_RE = /^[A-F0-9]{8}$/;
const DEVICE_CODE_STORAGE_PREFIX = "disposabl.device.code.v1:";
const DEFAULT_RETURN_TO_PATTERN = /^\/connect\?request=[A-Za-z0-9_-]+$/;
const DEFAULT_RETURN_TO_TTL_MS = 900_000;

export function normalizeDeviceCode(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.replace(/[\s-]/g, "").toUpperCase();
  return DEVICE_CODE_RE.test(cleaned) ? cleaned : "";
}

export function formatDeviceCode(raw: string | null | undefined): string {
  const cleaned = normalizeDeviceCode(raw);
  return cleaned ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : "";
}

export function readStoredDeviceCode(request: string): string {
  if (!request || typeof window === "undefined") return "";
  try {
    return normalizeDeviceCode(
      window.sessionStorage.getItem(`${DEVICE_CODE_STORAGE_PREFIX}${request}`),
    );
  } catch {
    return "";
  }
}

export function writeStoredDeviceCode(request: string, code?: string | null): void {
  if (!request || typeof window === "undefined") return;
  const key = `${DEVICE_CODE_STORAGE_PREFIX}${request}`;
  try {
    const normalized = normalizeDeviceCode(code);
    if (normalized) window.sessionStorage.setItem(key, normalized);
    else window.sessionStorage.removeItem(key);
  } catch {
    /* ignore storage errors */
  }
}

export function applyDeviceCodeChars(
  current: readonly string[],
  startIndex: number,
  raw: string,
): { next: string[]; focusIndex: number } | null {
  const cleaned = raw
    .replace(/[^a-fA-F0-9]/g, "")
    .toUpperCase()
    .slice(0, DEVICE_CODE_LENGTH);
  if (!cleaned) return null;
  const next = Array.from({ length: DEVICE_CODE_LENGTH }, (_, idx) => current[idx] ?? "");
  const start = cleaned.length >= DEVICE_CODE_LENGTH ? 0 : Math.max(0, startIndex);
  for (let i = 0; i < cleaned.length && start + i < DEVICE_CODE_LENGTH; i++) {
    next[start + i] = cleaned[i]!;
  }
  const empty = next.findIndex((c, idx) => idx >= start + cleaned.length && !c);
  const focusIndex =
    empty !== -1 ? empty : Math.min(DEVICE_CODE_LENGTH - 1, start + cleaned.length);
  return { next, focusIndex };
}

export function formatDeviceCodeCopy(chars: readonly string[]): string {
  const joined = chars.join("");
  return joined.length > 4 ? `${joined.slice(0, 4)}-${joined.slice(4)}` : joined;
}

export function sanitizeReturnTo(
  raw: string | null | undefined,
  extraPatterns?: readonly RegExp[],
): string | undefined {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return undefined;
  }
  if (DEFAULT_RETURN_TO_PATTERN.test(raw)) return raw;
  if (extraPatterns?.some((pattern) => pattern.test(raw))) return raw;
  return undefined;
}

export function createReturnToHelpers(
  storageKey: string,
  extraPatterns?: readonly RegExp[],
  ttlMs = DEFAULT_RETURN_TO_TTL_MS,
) {
  const sanitize = (raw: string | null | undefined) => sanitizeReturnTo(raw, extraPatterns);

  const read = (now = Date.now()): string | undefined => {
    if (typeof window === "undefined") return undefined;
    try {
      const parsed = JSON.parse(window.localStorage.getItem(storageKey) || "null") as {
        path?: unknown;
        ts?: unknown;
      } | null;
      if (
        typeof parsed?.path === "string" &&
        typeof parsed?.ts === "number" &&
        now - parsed.ts <= ttlMs
      ) {
        return sanitize(parsed.path);
      }
      window.localStorage.removeItem(storageKey);
    } catch {
      /* ignore storage errors */
    }
    return undefined;
  };

  const write = (value?: string, now = Date.now()) => {
    if (typeof window === "undefined") return;
    try {
      if (value) {
        window.localStorage.setItem(storageKey, JSON.stringify({ path: value, ts: now }));
      } else {
        window.localStorage.removeItem(storageKey);
      }
    } catch {
      /* ignore storage errors */
    }
  };

  return { sanitize, read, write };
}

export function DeviceCodeInput({
  value,
  onChange,
  disabled,
  label,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
  label: string;
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  useEffect(() => {
    refs.current[0]?.focus();
  }, []);

  const focusBox = (index: number) => {
    const el = refs.current[Math.max(0, Math.min(DEVICE_CODE_LENGTH - 1, index))];
    el?.focus();
    el?.select();
  };

  const setChar = (index: number, ch: string) => {
    const next = [...value];
    next[index] = ch;
    onChange(next);
  };

  const apply = (startIndex: number, raw: string) => {
    const result = applyDeviceCodeChars(value, startIndex, raw);
    if (!result) return;
    onChange(result.next);
    focusBox(result.focusIndex);
  };

  const onKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    const move: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: DEVICE_CODE_LENGTH - 1,
    };
    if (e.key in move) {
      e.preventDefault();
      focusBox(move[e.key]!);
    } else if (e.key === "Delete") {
      e.preventDefault();
      setChar(index, "");
    } else if (e.key === "Backspace") {
      e.preventDefault();
      if (value[index]) {
        setChar(index, "");
      } else if (index > 0) {
        setChar(index - 1, "");
        focusBox(index - 1);
      }
    }
  };

  const onCopy = (e: ClipboardEvent<HTMLInputElement>) => {
    const formatted = formatDeviceCodeCopy(value);
    if (!formatted) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", formatted);
  };

  return (
    <div
      className="flex w-full items-center justify-center gap-1 sm:gap-1.5"
      role="group"
      aria-label={label}
    >
      {value.map((char, index) => (
        <Fragment key={index}>
          {index === 4 && (
            <span
              className="shrink-0 px-0.5 font-mono text-base text-muted-foreground"
              aria-hidden="true"
            >
              -
            </span>
          )}
          <input
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="text"
            inputMode="text"
            className="h-11 min-w-0 flex-1 max-w-9 rounded-lg border border-input bg-card text-center font-mono text-base font-semibold text-foreground uppercase outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
            aria-label={`${label} character ${index + 1} of ${DEVICE_CODE_LENGTH}`}
            value={char}
            disabled={disabled}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) =>
              e.currentTarget.value ? apply(index, e.currentTarget.value) : setChar(index, "")
            }
            onKeyDown={(e) => onKeyDown(index, e)}
            onPaste={(e) => {
              e.preventDefault();
              apply(index, e.clipboardData.getData("text"));
            }}
            onCopy={onCopy}
          />
        </Fragment>
      ))}
    </div>
  );
}
