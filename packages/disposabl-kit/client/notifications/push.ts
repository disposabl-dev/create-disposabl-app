import { nativeInstallation, nativeNotifications, type PushClient } from "./index";

export type PushOpenHandler = (
  id: unknown,
  path: string | undefined,
  action: string,
  deliveryId?: unknown,
) => void;
export type PushReceiveHandler = (id: unknown, deliveryId?: unknown) => void;
export type PushTransport = {
  enable: (prompt: boolean) => Promise<void>;
  disable: () => Promise<void>;
  listen: (
    open: PushOpenHandler,
    onError: (error: unknown) => void,
    onReceive?: PushReceiveHandler,
  ) => () => void;
};

let pending: Promise<string> | undefined;
export const installation = () =>
  (pending ??= nativeInstallation().finally(() => {
    pending = undefined;
  }));
export const transport = (
  client: PushClient,
  environment: "sandbox" | "production" = "sandbox",
): PushTransport => nativeNotifications(client, environment);
