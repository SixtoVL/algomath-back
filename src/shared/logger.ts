import { env } from '../config/env.js'

type LogLevel = 'info' | 'warn' | 'error'

interface LogFields {
  requestId?: string
  [key: string]: unknown
}

function write(level: LogLevel, message: string, fields: LogFields = {}): void {
  if (env.NODE_ENV === 'test') {
    return
  }
  const entry = {
    time: new Date().toISOString(),
    level,
    message,
    ...fields,
  }
  const line = JSON.stringify(entry)
  if (level === 'error') {
    console.error(line)
  } else {
    console.log(line)
  }
}

export const logger = {
  info: (message: string, fields: LogFields = {}) => write('info', message, fields),
  warn: (message: string, fields: LogFields = {}) => write('warn', message, fields),
  error: (message: string, fields: LogFields = {}) => write('error', message, fields),
}
