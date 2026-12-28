import type { OneProjectOptions } from 'one'
import { configurePayments, resolveApp } from '@disposabl/kit/one'
import app from '../../disposabl.json'

export default resolveApp(app, configurePayments(app, import.meta))
  .options satisfies OneProjectOptions
