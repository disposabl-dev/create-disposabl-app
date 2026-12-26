import { createTypedI18n } from '@disposabl/kit/client/i18n'
import { appI18nConfig } from '../generated/i18n'

export const { I18nProvider, useI18n, useT, useDirection } = createTypedI18n(appI18nConfig)
export { appI18nConfig }
export type { AppLocale, AppMessageKey, AppMessageParams, AppRichTags } from '../generated/i18n'
