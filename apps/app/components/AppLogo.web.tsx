import { cn } from '@disposabl/kit/client/ui'
import { project } from '../lib/features'

const SIZES = {
  24: 'size-6',
  26: 'size-[26px]',
  34: 'size-[34px]',
  44: 'size-11',
  72: 'size-[72px]',
} as const

const toPublicHref = (path?: string) =>
  path ? `/${path.replace(/^\.?\/?public\//, '').replace(/^\/+/, '')}` : undefined

export function AppLogo({
  size = 34,
  className,
}: {
  size?: keyof typeof SIZES
  className?: string
}) {
  const lightSrc = toPublicHref(project.icon) ?? '/app-icon.png'
  const darkSrc = toPublicHref(project.iconDark)
  if (!darkSrc || darkSrc === lightSrc) {
    return (
      <img
        className={cn('shrink-0 object-contain', SIZES[size], className)}
        src={lightSrc}
        width={size}
        height={size}
        alt=""
      />
    )
  }
  return (
    <>
      <img
        data-theme-only="light"
        className={cn('shrink-0 object-contain', SIZES[size], className)}
        src={lightSrc}
        width={size}
        height={size}
        alt=""
      />
      <img
        data-theme-only="dark"
        className={cn('shrink-0 object-contain', SIZES[size], className)}
        src={darkSrc}
        width={size}
        height={size}
        alt=""
      />
    </>
  )
}
