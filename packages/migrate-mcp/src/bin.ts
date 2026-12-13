#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

import { createServer } from './server.js'
import { configFromEnv } from './tools.js'

// The protocol uses stdout. Each message for a person goes to stderr.
createServer(configFromEnv())
  .connect(new StdioServerTransport())
  .catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
