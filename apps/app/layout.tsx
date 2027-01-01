import './styles/globals.css'
import { RootShell } from '@disposabl/kit/client/shell'
import { features } from './lib/features'

export default function RootLayout() {
  return <RootShell appleAppId={features.appleAppId} />
}
