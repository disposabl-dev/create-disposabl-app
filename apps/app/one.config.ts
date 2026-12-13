import type { OneProjectOptions } from 'one'
import project from '../../disposabl.json'
import { resolveApp } from '../../packages/disposabl-kit/one'

export default resolveApp(project).options satisfies OneProjectOptions
