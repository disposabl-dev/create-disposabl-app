import type { OneProjectOptions } from 'one'
import { configureI18n, configurePayments, resolveApp } from '@disposabl/kit/one'
import project from '../../disposabl.json'

export default resolveApp(project, {
  ...configurePayments(project, import.meta),
  ...configureI18n(project, import.meta),
}).options satisfies OneProjectOptions
