import { useI18n, type AppLocale } from '../lib/i18n'
import { buttonVariants } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

export function LanguagePicker({
  variant = 'ghost',
  size = 'default',
}: {
  variant?: 'default' | 'outline' | 'ghost'
  size?: 'default' | 'sm' | 'lg'
}) {
  const i18n = useI18n()
  if (i18n.locales.length <= 1) return null

  const activeLabel = i18n.manifest[i18n.locale]?.nativeName ?? i18n.locale
  const ariaCurrentLabel =
    i18n.setting === 'system'
      ? `${i18n.t('settings.language.system')} (${activeLabel})`
      : activeLabel

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={buttonVariants({ variant, size })}
        aria-label={`${i18n.t('settings.language')}, ${ariaCurrentLabel}`}
      >
        <span>{activeLabel}</span>
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          ⌵
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={i18n.setting}
          onValueChange={(value) => {
            if (value === 'system') {
              i18n.setLocale('system')
            } else if (i18n.locales.includes(value as AppLocale)) {
              i18n.setLocale(value as AppLocale)
            }
          }}
        >
          <DropdownMenuRadioItem value="system">
            {i18n.t('settings.language.system')}
          </DropdownMenuRadioItem>
          {i18n.locales.map((code) => (
            <DropdownMenuRadioItem key={code} value={code}>
              {i18n.manifest[code]?.nativeName ?? code}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
