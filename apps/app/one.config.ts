import type { OneProjectOptions } from 'one'
import { configurePayments, resolveApp } from '@disposabl/kit/one'
import project from '../../disposabl.json'

export default resolveApp(project, configurePayments(project, import.meta))
  .options satisfies OneProjectOptions
