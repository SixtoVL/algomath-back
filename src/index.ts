import { createServer } from 'node:http'
import { createApp } from './app.js'
import { env } from './config/env.js'
import { logger } from './shared/logger.js'

const app = createApp()
const server = createServer(app)

server.listen(env.PORT, () => {
  logger.info(`Servidor corriendo en puerto ${env.PORT}`, {
    env: env.NODE_ENV,
  })
})
