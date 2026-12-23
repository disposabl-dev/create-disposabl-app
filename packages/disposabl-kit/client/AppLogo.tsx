import icon from '../../../apps/app/public/app-icon.png'

export function AppLogo({ size = 34 }: { size?: number }) {
  return (
    <img
      className="app-logo shrink-0 object-contain"
      src={icon}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      alt=""
    />
  )
}
