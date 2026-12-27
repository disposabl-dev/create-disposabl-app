import {
  nativeInstallation,
  nativeNotifications,
  type PushClient,
} from '@disposabl/kit/client/notifications'
import { environment } from '../generated/push'
export const installation = nativeInstallation
export const transport = (client: PushClient) => nativeNotifications(client, environment)
