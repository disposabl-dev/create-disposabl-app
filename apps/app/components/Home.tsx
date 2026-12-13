import './theme.css'
import { useState } from 'react'
import project from '../../../disposabl.json'

const pageStyle = {
  colorScheme: 'light dark',
  color: 'var(--app-foreground)',
  backgroundColor: 'var(--app-background)',
  boxSizing: 'border-box',
  fontFamily: 'var(--app-font)',
  minHeight: '100vh',
  padding: 24,
  paddingTop: 'calc(24px + env(safe-area-inset-top, 0px))',
  paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
} satisfies One.CSSProperties

export default function Home() {
  const [count, setCount] = useState(0)

  return (
    <main style={pageStyle}>
      <h1 style={{ margin: '0 0 16px', fontSize: 34, lineHeight: '41px' }}>{project.name}</h1>
      <button
        type="button"
        style={{
          color: 'var(--app-foreground)',
          backgroundColor: 'var(--app-control)',
          border: 0,
          borderRadius: 'var(--app-radius)',
          minHeight: 44,
          minWidth: 64,
          padding: '10px 16px',
          fontFamily: 'inherit',
          fontSize: 17,
          fontWeight: 600,
          lineHeight: '24px',
        }}
        onClick={() => setCount((current) => current + 1)}
      >
        Count {count}
      </button>
    </main>
  )
}
