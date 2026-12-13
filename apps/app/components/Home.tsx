import './theme.css'
import './Home.css'
import { AppLogo } from '@disposabl/kit/client/logo'
import { Link, One } from 'one'
import { useState, type ReactNode } from 'react'
import project from '../../../disposabl.json'
import { Devices } from './Devices'

const guides = [
  {
    name: 'Web',
    icon: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20zm0 0c-6 5-6 15 0 20 6-5 6-15 0-20zM2 12h20',
    title: 'Open your website',
    text: 'Run these commands in your project folder, then open the local URL printed in your terminal. You can start without Convex.',
    commands: ['bun install', 'bun run dev:web'],
  },
  {
    name: 'Native apps',
    icon: 'M8 2h8a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3zm3 16h2',
    title: 'Build for iOS, Android and macOS',
    text: 'Choose your platforms in disposabl.json. Build the same screen locally with One, or push to main for builds in GitHub Actions.',
    commands: ['cd apps/app', 'one build --target ios-simulator'],
  },
  {
    name: 'Accounts',
    icon: 'M18 10H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2zm-11 0V7a5 5 0 0 1 10 0v3m-5 5v2',
    title: 'Add sign-in with Convex',
    text: 'Copy .env.example to .env.local in the project root. Fill in your Convex deployment and URL, then start both services to try sign-in.',
    commands: ['bun run dev'],
  },
  {
    name: 'API & MCP',
    icon: 'm7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18',
    title: 'Connect an AI assistant',
    text: 'Use the siteUrl below with /api for HTTP requests or /mcp for an AI assistant. Sign in to review the permissions it requests.',
    commands: ['cd packages/backend', "bunx convex run --component staticHosting lib:getUrls '{}'"],
  },
]

function Commands({ lines }: { lines: string[] }) {
  const [result, setResult] = useState('')
  async function copy() {
    try {
      const copied = await One.Clipboard.setString(lines.join('\n'))
      setResult(copied ? 'Copied' : 'Copy failed')
    } catch {
      setResult('Copy failed')
    }
  }
  return (
    <div className="terminal">
      <button type="button" aria-label="Copy commands" onClick={copy}>
        {result || (
          <svg
            width={17}
            height={17}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            aria-hidden="true"
          >
            <rect x="8" y="8" width="13" height="13" rx="3" />
            <path d="M15 5a2 2 0 0 0-2-2H6a3 3 0 0 0-3 3v7a2 2 0 0 0 2 2" />
          </svg>
        )}
      </button>
      {lines.map((line) => (
        <code key={line}>
          <span aria-hidden="true">$ </span>
          {line}
        </code>
      ))}
    </div>
  )
}

function StarterGuide() {
  const [guide, setGuide] = useState(guides[0])
  return (
    <section className="starter-guide" aria-label="Starter guides">
      <div className="guide-options">
        {guides.map((item) => (
          <button
            key={item.name}
            data-choice={item.name}
            type="button"
            aria-pressed={item === guide}
            onClick={() => setGuide(item)}
          >
            <svg
              width={19}
              height={19}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d={item.icon} />
            </svg>
            {item.name}
          </button>
        ))}
      </div>
      <div className="guide-content">
        <div aria-live="polite">
          <h2>{guide.title}</h2>
          <p>{guide.text}</p>
        </div>
        <Commands key={guide.name} lines={guide.commands} />
      </div>
    </section>
  )
}

export default function Home({ actions }: { actions?: ReactNode }) {
  return (
    <main className="starter">
      <header className="starter-header">
        <div className="starter-brand" data-testid="app-name">
          <AppLogo />
          {project.name}
        </div>
        {actions}
      </header>
      <section className="starter-hero">
        <div className="starter-intro">
          <h1>
            Your app is running<span aria-hidden="true">.</span>
          </h1>
          <p>
            Edit <code>apps/app/components/Home.tsx</code> and save to see your changes here.
          </p>
          <div className="starter-links">
            <Link
              href="https://github.com/disposabl-dev/create-disposabl-app#readme"
              target="_blank"
              rel="noopener noreferrer"
            >
              Starter guide <span aria-hidden="true">↗</span>
            </Link>
            <Link href="https://onestack.dev/docs" target="_blank" rel="noopener noreferrer">
              One docs <span aria-hidden="true">↗</span>
            </Link>
          </div>
        </div>
        <Devices />
      </section>
      <StarterGuide />
    </main>
  )
}
