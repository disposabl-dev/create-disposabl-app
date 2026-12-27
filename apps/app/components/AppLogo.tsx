import { cn } from '@disposabl/kit/client/ui'
import icon from '../public/app-icon.png'

const SIZES = {
  24: 'size-6',
  26: 'size-[26px]',
  34: 'size-[34px]',
  44: 'size-11',
  72: 'size-[72px]',
} as const

export function AppLogo({
  size = 34,
  className,
}: {
  size?: keyof typeof SIZES
  className?: string
}) {
  return (
    <img
      className={cn('shrink-0 object-contain', SIZES[size], className)}
      src={icon}
      width={size}
      height={size}
      alt=""
    />
  )
}
