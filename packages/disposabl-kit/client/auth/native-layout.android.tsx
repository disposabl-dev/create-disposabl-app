import { SchemeProvider, Slot, getUserScheme, setUserScheme, useSystemScheme } from "one";
import { useEffect } from "react";

export const isMobilePlatform = true;

export function NativeRootLayout() {
  const system = useSystemScheme();
  useEffect(() => {
    try {
      setUserScheme(getUserScheme().setting);
    } catch {
      /* unavailable on some simulators */
    }
  }, []);
  return (
    <>
      <SchemeProvider>
        <Slot />
      </SchemeProvider>
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-[env(safe-area-inset-top,0px)] bg-background ${system === "dark" ? "scheme-dark" : "scheme-light"}`}
      />
    </>
  );
}
