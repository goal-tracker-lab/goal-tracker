import { describe, expect, it } from 'vitest'
import { createAppOwner } from '@evolu/common'
import { newOwnerSecret } from '../src/evolu/secret.ts'
import { evoluConfig } from '../src/evolu/config.ts'

describe('database configuration', () => {
  const owner = createAppOwner(newOwnerSecret())
  it('never lets Evolu pick its default public relay: transports stay empty, sync is switched on by the tracker only', () => {
    // Left out, Evolu syncs the owner with wss://free.evoluhq.com/, a third party's testing relay.
    expect(evoluConfig({ secret: newOwnerSecret() }, owner).transports).toEqual([])
    expect(evoluConfig({ secret: newOwnerSecret(), relayUrl: 'wss://relay.example.com' }, owner).transports).toEqual([])
  })
  it('keeps the database on disk unless asked otherwise, and names the app', () => {
    expect(evoluConfig({ secret: newOwnerSecret() }, owner).memoryOnly).toBe(false)
    expect(evoluConfig({ secret: newOwnerSecret(), memoryOnly: true }, owner).memoryOnly).toBe(true)
    expect(String(evoluConfig({ secret: newOwnerSecret() }, owner).appName)).toBe('GoalTracker')
  })
  it('passes the delete callback only when given one, so Evolu reloads the page otherwise', () => {
    expect('onDatabaseDeleted' in evoluConfig({ secret: newOwnerSecret() }, owner)).toBe(false)
    const callback = () => {}
    expect(evoluConfig({ secret: newOwnerSecret(), onDatabaseDeleted: callback }, owner).onDatabaseDeleted).toBe(callback)
  })
})
