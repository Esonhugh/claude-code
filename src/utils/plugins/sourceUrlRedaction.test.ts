import { describe, expect, test } from 'bun:test'
import {
  formatSourceForDisplay,
  getMarketplaceSourceDisplay,
} from './marketplaceHelpers.js'
import {
  formatSourceUrlForDisplay,
  REDACTED_URL,
  redactSourceUrl,
  stripUrlSecrets,
} from './sourceUrlRedaction.js'

// Expected values are what official 2.1.332 prints for the same source in
// `claude plugin marketplace list` and on `marketplace add` (#1673).
describe('formatSourceUrlForDisplay', () => {
  test.each([
    [
      'http://user:pw@127.0.0.1:18673/marketplace.json?token=s3cret&ref=main',
      'http://127.0.0.1:18673/marketplace.json?***&ref=main',
    ],
    [
      'http://127.0.0.1:18673/marketplace.json?ref=main&version=1.0',
      'http://127.0.0.1:18673/marketplace.json?ref=main&version=1.0',
    ],
    [
      'http://127.0.0.1:18673/m.json?ref=feat%2Fx&path=a/b&branch=x%20y',
      'http://127.0.0.1:18673/m.json?ref=feat%2Fx&path=a/b&***',
    ],
    [
      'http://127.0.0.1:18673/m.json?REF=main&flag&=v&k=',
      'http://127.0.0.1:18673/m.json?REF=main&***&***&***',
    ],
    ['https://example.com/m.json?ref=a+b', 'https://example.com/m.json?***'],
    ['https://example.com/m.json?r%65f=main', 'https://example.com/m.json?r%65f=main'],
    [
      'https://example.com/m.json?ref=main&ref=dev',
      'https://example.com/m.json?ref=main&ref=dev',
    ],
  ])('query: %s', (input, expected) => {
    expect(formatSourceUrlForDisplay(input)).toBe(expected)
  })

  test.each([
    ['https://user:tok@example.com/org/repo.git', 'https://example.com/org/repo.git'],
    ['http://tok@127.0.0.1:18673/marketplace.json', 'http://127.0.0.1:18673/marketplace.json'],
    ['https://user@example.com/org/repo/', 'https://example.com/org/repo/'],
    ['https://u:p@example.com/a@b/marketplace.json', REDACTED_URL],
  ])('userinfo: %s', (input, expected) => {
    expect(formatSourceUrlForDisplay(input)).toBe(expected)
  })

  test.each([
    ['http://127.0.0.1:18673/marketplace.json#frag', 'http://127.0.0.1:18673/marketplace.json'],
    ['https://example.com/org/repo/?ref=main#x', 'https://example.com/org/repo/?ref=main'],
  ])('fragment: %s', (input, expected) => {
    expect(formatSourceUrlForDisplay(input)).toBe(expected)
  })

  test.each([
    'https://example.com/org/repo/',
    'https://example.com/a@b/marketplace.json',
    'ssh://git@example.com/org/repo.git',
    'git@example.com:org/repo.git',
    'owner/repo',
  ])('unchanged: %s', input => {
    expect(formatSourceUrlForDisplay(input)).toBe(input)
  })

  test('scp-style with a query drops the user and query', () => {
    expect(formatSourceUrlForDisplay('git@example.com:org/repo.git?token=x')).toBe(
      'example.com:org/repo.git',
    )
  })

  test('scp-style with a password is replaced', () => {
    expect(formatSourceUrlForDisplay('user:tok@example.com:org/repo.git')).toBe(REDACTED_URL)
  })

  // Official rejects this source on add; the value follows the recovered formatter.
  test('ssh:// with a password drops the userinfo', () => {
    expect(formatSourceUrlForDisplay('ssh://git:pw@example.com/org/repo.git')).toBe(
      'ssh://example.com/org/repo.git',
    )
  })
})

describe('stripUrlSecrets', () => {
  test('removes userinfo, query, fragment and the trailing slash', () => {
    expect(
      stripUrlSecrets('http://user:pw@127.0.0.1:18673/marketplace.json?token=s3cret&ref=main'),
    ).toBe('http://127.0.0.1:18673/marketplace.json')
    expect(stripUrlSecrets('http://127.0.0.1:18673/dir/marketplace.json?ref=v1#x')).toBe(
      'http://127.0.0.1:18673/dir/marketplace.json',
    )
    expect(stripUrlSecrets('https://example.com/org/repo/')).toBe('https://example.com/org/repo')
  })

  test('an "@" after the authority with userinfo is ambiguous', () => {
    expect(stripUrlSecrets('https://u:p@example.com/m.json?x=a@b')).toBe(REDACTED_URL)
  })
})

describe('redactSourceUrl', () => {
  test.each([
    'https://example.com/org/repo.git',
    'ssh://git@example.com/org/repo.git',
    'git@example.com:org/repo.git',
    'owner/repo',
  ])('leaves %s alone', input => {
    expect(redactSourceUrl(input)).toBe(input)
  })

  test('strips a token from an https clone URL', () => {
    expect(redactSourceUrl('https://x-access-token:ghp_abc@github.com/org/repo.git')).toBe(
      'https://github.com/org/repo.git',
    )
  })
})

describe('source formatters', () => {
  const credentialed = {
    source: 'url' as const,
    url: 'https://user:pw@example.com/marketplace.json?token=s3cret&ref=main',
  }

  test('formatSourceForDisplay redacts url and git sources', () => {
    expect(formatSourceForDisplay(credentialed)).toBe(
      'https://example.com/marketplace.json?***&ref=main',
    )
    expect(
      formatSourceForDisplay({
        source: 'git',
        url: 'https://tok@example.com/org/repo.git',
        ref: 'main',
      }),
    ).toBe('git:https://example.com/org/repo.git@main')
    expect(formatSourceForDisplay({ source: 'github', repo: 'owner/repo', ref: 'main' })).toBe(
      'github:owner/repo@main',
    )
  })

  test('getMarketplaceSourceDisplay redacts url and git sources', () => {
    expect(getMarketplaceSourceDisplay(credentialed)).toBe(
      'https://example.com/marketplace.json?***&ref=main',
    )
    expect(getMarketplaceSourceDisplay({ source: 'github', repo: 'owner/repo' })).toBe('owner/repo')
  })

  // The #1648 repoint hint compares the two formatted sources: when they only
  // differ in a redacted secret it says "from a different source" instead of
  // printing two identical URLs.
  test('sources differing only in a secret format identically', () => {
    const rotated = {
      source: 'url' as const,
      url: 'https://user:other@example.com/marketplace.json?token=new&ref=main',
    }
    expect(formatSourceForDisplay(rotated)).toBe(formatSourceForDisplay(credentialed))
  })
})
