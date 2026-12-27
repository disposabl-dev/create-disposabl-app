import { createContext, useContext } from "react";

export type McpToolContentBlock = { type?: string; text?: string };
export type McpToolResultLike = {
  structuredContent?: unknown;
  content?: McpToolContentBlock[];
  isError?: boolean;
};

export type McpAppContextValue<T = unknown> = {
  isMcp: true;
  isConnected: boolean;
  data: T | null;
  rawResult: McpToolResultLike | null;
  busy: boolean;
  error: string | null;
  callTool: <R = unknown>(name: string, args?: Record<string, unknown>) => Promise<R | null>;
  openLink: (url: string) => void;
  refresh: () => Promise<void>;
};

export type McpInjectedProps<T = unknown> = {
  data?: T | null;
  loading?: boolean;
  error?: string | null;
  callTool?: McpAppContextValue["callTool"];
  openLink?: McpAppContextValue["openLink"];
  refresh?: McpAppContextValue["refresh"];
};

export const McpAppContext = createContext<McpAppContextValue<any> | null>(null);
export const useMcpApp = <T = unknown,>(): McpAppContextValue<T> | null =>
  useContext(McpAppContext) as McpAppContextValue<T> | null;

export function parseToolResult<T>(result: McpToolResultLike | null | undefined): T | null {
  if (!result || result.isError) return null;
  if (result.structuredContent !== undefined) return result.structuredContent as T;
  const textBlock = result.content?.find(
    (b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string",
  );
  if (!textBlock) return null;
  try {
    return JSON.parse(textBlock.text) as T;
  } catch {
    return null;
  }
}
