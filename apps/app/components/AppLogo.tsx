import { cn } from '@disposabl/kit/client/ui'
import { useUserScheme } from 'one'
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
  const { value: scheme } = useUserScheme()
  const lightSrc = toPublicHref(project.icon) ?? '/app-icon.png'
  const darkSrc = toPublicHref(project.iconDark)
  return (
    <img
      className={cn('shrink-0 object-contain', SIZES[size], className)}
      src={scheme === 'dark' && darkSrc ? darkSrc : lightSrc}
      width={size}
      height={size}
      alt=""
    />
  )
}
