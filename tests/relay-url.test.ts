import { describe, expect, it } from 'vitest'
import { normalizeRelayUrl } from '../src/evolu/config.ts'

describe('relay address', () => {
  it('accepts a secure address, tidying case and the trailing slash', () => {
    expect(normalizeRelayUrl(' WSS://Relay.Example.com ')).toBe('wss://relay.example.com/')
  })
  it('accepts a plain ws:// address only for a relay on this computer', () => {
    expect(normalizeRelayUrl('ws://localhost:4000')).toContain('localhost:4000')
    expect(normalizeRelayUrl('ws://127.0.0.1:4000/')).toContain('127.0.0.1:4000')
  })
  it('refuses plain ws:// to any other machine, which a browser would block anyway and which sends data unencrypted', () => {
    expect(() => normalizeRelayUrl('ws://relay.example.com')).toThrow(/ws:\/\/ only for a relay on this computer|wss:\/\//)
    expect(() => normalizeRelayUrl('ws://192.168.1.5:4000')).toThrow(/wss:\/\//)
  })
  it('refuses addresses that are not websocket addresses', () => {
    expect(() => normalizeRelayUrl('https://example.com')).toThrow(/relay address/)
    expect(() => normalizeRelayUrl('')).toThrow(/relay address/)
  })
})
