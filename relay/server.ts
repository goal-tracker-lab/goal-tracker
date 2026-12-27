import { ByteSizeLiteral, byteSizeToByteLength, createConsole, createConsoleFormatter, env, optional, Port, PortFromString, union, withDefault } from '@evolu/common'
import { installPolyfills } from '@evolu/common/polyfills'
import { createRelay, createRelayDeps, runMain } from '@evolu/nodejs'
import { mkdirSync } from 'node:fs'
import { createPolicy, parseAllowedOwners } from './policy.ts'

installPolyfills()

/**
 * A personal Evolu relay that serves only the owners in ALLOWED_OWNER_IDS. Same settings as the stock
 * relay image (PORT, EVOLU_RELAY_LOG_LEVEL, EVOLU_RELAY_MAX_OWNER_BYTES) plus the guest list. The
 * database lives in ./data; mount a volume there.
 */
const RelayEnv = env({
  port: withDefault(optional(PortFromString), Port.orThrow(4000)),
  EVOLU_RELAY: {
    logLevel: optional(union('trace', 'debug', 'log', 'info', 'warn', 'error', 'silent')),
    maxOwnerBytes: optional(ByteSizeLiteral),
  },
})

const deps = {
  ...createRelayDeps(),
  console: createConsole({ formatter: createConsoleFormatter()({ timestampFormat: 'relative' }) }),
}

await runMain(deps)(run => {
  const config = RelayEnv.orThrow(process.env, { errors: 'all' })
  if (config.logLevel !== undefined) run.deps.console.setLevel(config.logLevel)
  const allowed = parseAllowedOwners(process.env.ALLOWED_OWNER_IDS)
  const policy = createPolicy({
    allowed,
    ...(config.maxOwnerBytes === undefined ? {} : { maxOwnerBytes: byteSizeToByteLength(config.maxOwnerBytes) }),
  })

  mkdirSync('data', { recursive: true })
  process.chdir('data')
  run.deps.console.log(`Serving ${allowed.length} owner(s).`)
  return run(createRelay({ port: config.port, ...policy }))
})
