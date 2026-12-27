import {
  nativeInstallation,
  nativeNotifications,
  type PushClient,
} from '@disposabl/kit/client/notifications'
import { environment } from '../generated/push'
let pending: Promise<string> | undefined
export const installation = () =>
  (pending ??= nativeInstallation().finally(() => {
    pending = undefined
  }))
export const transport = (client: PushClient) => nativeNotifications(client, environment)
