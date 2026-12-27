import { SchemeProvider, Slot, getUserScheme, setUserScheme } from "one";
import { useEffect } from "react";

export const isMobilePlatform = true;

export function NativeRootLayout(_props: { installMacMenu?: boolean }) {
  useEffect(() => {
    try {
      setUserScheme(getUserScheme().setting);
    } catch {
      /* unavailable on some simulators */
    }
  }, []);
  return (
    <SchemeProvider>
      <Slot />
    </SchemeProvider>
  );
}
