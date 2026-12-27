import { describe, expect, it } from 'vitest'
import { createDeviceSettings } from '../../src/app/device.ts'
import { newOwnerSecret } from '../../src/evolu/secret.ts'

const memory = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  }
}

describe('device settings', () => {
  it('starts with nothing on a new device', () => {
    expect(createDeviceSettings(memory()).identity()).toEqual({ state: 'none' })
  })

  it('keeps the owner secret across launches', () => {
    const storage = memory()
    const secret = newOwnerSecret()
    createDeviceSettings(storage).saveSecret(secret)
    const read = createDeviceSettings(storage).identity()
    expect(read.state).toBe('ready')
    if (read.state === 'ready') expect(read.secret).toEqual(secret)
  })

  it('reports a damaged secret instead of pretending the device is new', () => {
    // A new owner would be created next, and the data on this device would look lost.
    for (const bad of ['', 'zz', 'ab', 'a'.repeat(63), 'g'.repeat(64)]) {
      const storage = memory()
      storage.setItem('gt.secret', bad)
      const read = createDeviceSettings(storage).identity()
      expect(read.state).toBe(bad === '' ? 'none' : 'damaged')
    }
  })

  it('refuses to overwrite an existing secret unless asked to replace it', () => {
    const storage = memory()
    const settings = createDeviceSettings(storage)
    const first = newOwnerSecret()
    settings.saveSecret(first)
    expect(() => settings.saveSecret(newOwnerSecret())).toThrow(/already/i)
    const second = newOwnerSecret()
    settings.saveSecret(second, { replace: true })
    const read = settings.identity()
    if (read.state === 'ready') expect(read.secret).toEqual(second)
  })

  it('stores the relay address in its normal form and says what is wrong with a bad one', () => {
    const settings = createDeviceSettings(memory())
    expect(settings.relayUrl()).toBeUndefined()
    settings.saveRelayUrl('  WSS://Relay.Example.com ')
    expect(settings.relayUrl()).toBe('wss://relay.example.com/')
    expect(() => settings.saveRelayUrl('https://relay.example.com')).toThrow(/relay address/i)
  })

  it('removes the relay address when given an empty one', () => {
    const settings = createDeviceSettings(memory())
    settings.saveRelayUrl('wss://relay.example.com')
    settings.saveRelayUrl('   ')
    expect(settings.relayUrl()).toBeUndefined()
  })

  it('forgets everything on this device', () => {
    const storage = memory()
    const settings = createDeviceSettings(storage)
    settings.saveSecret(newOwnerSecret())
    settings.saveRelayUrl('wss://relay.example.com')
    settings.forget()
    expect(settings.identity()).toEqual({ state: 'none' })
    expect(settings.relayUrl()).toBeUndefined()
    expect(storage.map.size).toBe(0)
  })

  it('leaves other keys in storage alone', () => {
    const storage = memory()
    storage.setItem('someone-else', 'keep')
    const settings = createDeviceSettings(storage)
    settings.saveSecret(newOwnerSecret())
    settings.forget()
    expect(storage.getItem('someone-else')).toBe('keep')
  })

  it('remembers which owner the stored data belongs to, and forgets it with the key', () => {
    const storage = memory()
    const device = createDeviceSettings(storage)
    expect(device.ownerId()).toBeUndefined()
    device.saveOwnerId('abc')
    expect(createDeviceSettings(storage).ownerId()).toBe('abc')
    device.forget()
    expect(device.ownerId()).toBeUndefined()
  })

  it('forgetting on behalf of an old tab leaves a newer secret alone', () => {
    const storage = memory()
    const device = createDeviceSettings(storage)
    const old = newOwnerSecret()
    const fresh = newOwnerSecret()
    device.saveSecret(fresh)
    device.saveOwnerId('fresh-owner')
    device.forgetIfStill(old)
    expect(device.identity().state).toBe('ready')
    expect(device.ownerId()).toBe('fresh-owner')
    device.forgetIfStill(fresh)
    expect(device.identity()).toEqual({ state: 'none' })
    expect(device.ownerId()).toBeUndefined()
  })
})
