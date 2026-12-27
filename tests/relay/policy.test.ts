import { describe, expect, it } from 'vitest'
import { createAppOwner } from '@evolu/common'
import { newOwnerSecret } from '../../src/evolu/secret.ts'
import { createPolicy, parseAllowedOwners } from '../../relay/policy.ts'

const idOf = () => createAppOwner(newOwnerSecret()).id as string
const signal = new AbortController().signal

describe('which owners the relay accepts', () => {
  it('reads a comma- or space-separated list of owner ids', () => {
    const [a, b] = [idOf(), idOf()]
    expect(parseAllowedOwners(`${a}, ${b}`)).toEqual([a, b])
    expect(parseAllowedOwners(` ${a}\n${b} `)).toEqual([a, b])
  })
  it('refuses to start with no owners, so a missing setting never opens the relay to everyone', () => {
    expect(() => parseAllowedOwners(undefined)).toThrow(/ALLOWED_OWNER_IDS/)
    expect(() => parseAllowedOwners('')).toThrow(/ALLOWED_OWNER_IDS/)
    expect(() => parseAllowedOwners(' , ')).toThrow(/ALLOWED_OWNER_IDS/)
  })
  it('names the entry that is not an owner id', () => {
    expect(() => parseAllowedOwners(`${idOf()},not-an-id`)).toThrow(/not-an-id/)
  })
  it('admits listed owners and nobody else', async () => {
    const mine = idOf()
    const policy = createPolicy({ allowed: [mine] })
    expect(await policy.isOwnerAllowed(mine as never, { signal })).toBe(true)
    expect(await policy.isOwnerAllowed(idOf() as never, { signal })).toBe(false)
  })
  it('refuses writes from owners that are not listed, even if one got past the connection check', () => {
    const mine = idOf()
    const policy = createPolicy({ allowed: [mine] })
    expect(policy.isOwnerWithinQuota(mine as never, 10)).toBe(true)
    expect(policy.isOwnerWithinQuota(idOf() as never, 10)).toBe(false)
  })
  it('caps what one owner may store when a limit is set', () => {
    const mine = idOf()
    const policy = createPolicy({ allowed: [mine], maxOwnerBytes: 1000 })
    expect(policy.isOwnerWithinQuota(mine as never, 1000)).toBe(true)
    expect(policy.isOwnerWithinQuota(mine as never, 1001)).toBe(false)
  })
  it('does not admit a connection that was already cancelled', async () => {
    const mine = idOf()
    const controller = new AbortController()
    controller.abort()
    expect(await createPolicy({ allowed: [mine] }).isOwnerAllowed(mine as never, { signal: controller.signal })).toBe(false)
  })
})
