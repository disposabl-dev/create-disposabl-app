import { Slot } from "one";
import type { ReactNode } from "react";

export interface RootShellProps {
  lang?: string;
  lightColor?: string;
  darkColor?: string;
  appleAppId?: string | number;
  appleAppArgument?: string;
  head?: ReactNode;
}

export function RootShell(_props: RootShellProps = {}) {
  return <Slot />;
}
