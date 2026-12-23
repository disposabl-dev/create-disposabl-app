import { describe, expect, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { STARTER_APP_ID, validateAppIdentity } from '../scripts/check-identity'

const ROOT = resolve(import.meta.dir, '../../..')

function makeFakePng(width: number, height: number, extraByte = 1): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 2 // RGB opaque
  buf[32] = extraByte
  return buf
}

function makeTempApp(
  manifest: Record<string, unknown>,
  iconBytes?: Buffer | 'copy-starter',
): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'disposabl-identity-'))
  mkdirSync(join(dir, 'apps/app/public'), { recursive: true })
  writeFileSync(join(dir, 'disposabl.json'), JSON.stringify(manifest, null, 2) + '\n')
  if (iconBytes === 'copy-starter') {
    copyFileSync(join(ROOT, 'apps/app/public/app-icon.png'), join(dir, 'apps/app/public/app-icon.png'))
  } else if (iconBytes) {
    writeFileSync(join(dir, 'apps/app/public/app-icon.png'), iconBytes)
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

describe('app identity and 1024x1024 icon gate', () => {
  test('passes on the starter template repository in default mode and fails in --strict mode', () => {
    const templateRes = validateAppIdentity(ROOT)
    expect(templateRes.ok).toBe(true)
    expect(templateRes.isStarterTemplate).toBe(true)
    expect(templateRes.icon.width).toBe(1024)
    expect(templateRes.icon.height).toBe(1024)

    const strictRes = validateAppIdentity(ROOT, { strict: true })
    expect(strictRes.ok).toBe(false)
    expect(strictRes.errors.some((e) => e.includes(STARTER_APP_ID))).toBe(true)
    expect(strictRes.errors.some((e) => e.includes('default Disposabl starter icon'))).toBe(true)
  })

  test('passes for a properly configured generated app with a bespoke 1024x1024 PNG icon', () => {
    const app = makeTempApp(
      {
        name: 'Focus List',
        id: 'com.acme.focuslist',
        scheme: 'focuslist',
        icon: './public/app-icon.png',
        iconBackgroundColor: '#FAF9F6',
      },
      makeFakePng(1024, 1024),
    )
    try {
      const res = validateAppIdentity(app.dir, { strict: true })
      expect(res.ok).toBe(true)
      expect(res.errors).toEqual([])
      expect(res.icon.width).toBe(1024)
      expect(res.icon.height).toBe(1024)
      expect(res.icon.isStarterIcon).toBe(false)
    } finally {
      app.cleanup()
    }
  })

  test('catches invalid name, bundle ID, undersized icon, non-square icon, and default starter icon', () => {
    const app = makeTempApp(
      {
        name: '24Hour Tasks',
        id: 'Invalid-Bundle-ID',
        scheme: 'Bad_Scheme',
        iconBackgroundColor: 'not-hex',
      },
      makeFakePng(512, 512),
    )
    try {
      const res = validateAppIdentity(app.dir)
      expect(res.ok).toBe(false)
      expect(res.errors.some((e) => e.includes('must start with an ASCII letter'))).toBe(true)
      expect(res.errors.some((e) => e.includes('reverse-DNS'))).toBe(true)
      expect(res.errors.some((e) => e.includes('URL scheme'))).toBe(true)
      expect(res.errors.some((e) => e.includes('hex color'))).toBe(true)
      expect(res.errors.some((e) => e.includes('at least 1024x1024'))).toBe(true)
    } finally {
      app.cleanup()
    }

    const starterIconApp = makeTempApp(
      {
        name: 'My Real App',
        id: 'com.acme.myrealapp',
        scheme: 'myrealapp',
      },
      'copy-starter',
    )
    try {
      const res = validateAppIdentity(starterIconApp.dir)
      expect(res.ok).toBe(false)
      expect(res.errors.some((e) => e.includes('default Disposabl starter icon'))).toBe(true)
    } finally {
      starterIconApp.cleanup()
    }
  })

  test('ships AGENTS.md and .agents/skills/disposabl/SKILL.md with identity and 1024x1024 icon guidance', () => {
    const agentsPath = resolve(ROOT, 'AGENTS.md')
    const skillPath = resolve(ROOT, '.agents/skills/disposabl/SKILL.md')
    expect(existsSync(agentsPath)).toBe(true)
    expect(existsSync(skillPath)).toBe(true)

    const agents = readFileSync(agentsPath, 'utf8')
    const skill = readFileSync(skillPath, 'utf8')
    expect(agents).toContain('.agents/skills/disposabl/SKILL.md')
    expect(agents).toContain('check:identity')
    expect(skill).toContain('1024 × 1024')
    expect(skill).toContain('disposabl.json')
    expect(skill).toContain('apps/app/public/app-icon.png')
    expect(skill).toContain('disposabl devices')
  })
})
