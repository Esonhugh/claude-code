import { isIPv4, isIPv6 } from 'net'

export const ARCHIVE_URL_POLICY =
  'Archive URLs must use https:// and must not point at a loopback, link-local, or cloud-metadata host'

const METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
  'ip6-localhost',
  'ip6-loopback',
  'localhost.localdomain',
  'localhost4',
  'localhost4.localdomain4',
  'localhost6',
  'localhost6.localdomain6',
])
const METADATA_IPV4 = new Set(['100.100.100.200', '168.63.129.16', '192.0.0.192'])
const IPV4_OCTET = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i
const IPV6_ZONE = /%[0-9a-z.:-]+$/i

// IPv4 as 4 bytes, IPv6 as 16 bytes; undefined when the text is neither.
function ipBytes(address: string): number[] | undefined {
  if (!address.includes(':')) {
    const octets = address.split('.')
    return octets.length === 4 && octets.every(o => IPV4_OCTET.test(o))
      ? octets.map(Number)
      : undefined
  }
  const bare = address.replace(IPV6_ZONE, '')
  const tailAt = bare.lastIndexOf(':') + 1
  const v4Tail = ipBytes(bare.slice(tailAt))
  const halves = (v4Tail ? bare.slice(0, tailAt) + '0:0' : bare)
    .split('::')
    .map(half => (half ? half.split(':') : []))
  const [head = [], tail] = halves
  const missing = 8 - halves.flat().length
  if (
    halves.length > 2 ||
    (tail ? missing < 1 : missing !== 0) ||
    !halves.flat().every(group => IPV6_GROUP.test(group))
  ) {
    return undefined
  }
  const bytes = [...head, ...Array<string>(missing).fill('0'), ...(tail ?? [])]
    .flatMap(group => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255])
  return v4Tail ? [...bytes.slice(0, 12), ...v4Tail] : bytes
}

const METADATA_IPV6 = new Set(
  [
    'fd00:ec2::254',
    'fd00:ec2::23',
    'fd20:ce::254',
    'fd00:c1::a9fe:a9fe',
    'fd00:a9fe:a9fe::1',
  ].map(address => String(ipBytes(address))),
)

function isLoopbackOrLinkLocalV4([a = 0, b = 0]: number[]): boolean {
  return a === 127 || (a === 169 && b === 254) || a === 0
}

function isNat64Prefix(bytes: number[]): boolean {
  return bytes[0] === 0 && bytes[1] === 100 && bytes[2] === 255 && bytes[3] === 155
}

function isLocalUseNat64(bytes: number[]): boolean {
  return isNat64Prefix(bytes) && bytes[4] === 0 && bytes[5] === 1
}

// IPv4 addresses an IPv6 address carries (6to4, mapped, compatible, NAT64, ISATAP).
function embeddedIPv4(bytes: number[]): number[][] {
  const embedded: number[][] = []
  if (bytes[0] === 0x20 && bytes[1] === 0x02) embedded.push(bytes.slice(2, 6))
  const zeroPrefix = bytes.slice(0, 10).every(b => b === 0)
  const mapped = zeroPrefix && bytes[10] === 255 && bytes[11] === 255
  const compatible = zeroPrefix && bytes[10] === 0 && bytes[11] === 0
  const nat64 = isNat64Prefix(bytes) && bytes.slice(4, 12).every(b => b === 0)
  const isatap =
    (bytes[8] === 0 || bytes[8] === 2) &&
    bytes[9] === 0 &&
    bytes[10] === 0x5e &&
    bytes[11] === 0xfe
  if (mapped || compatible || nat64 || isatap) embedded.push(bytes.slice(12, 16))
  return embedded
}

export function isDisallowedArchiveHost(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host.endsWith('.')) host = host.slice(0, -1)
  if (host === '' || host === 'localhost' || host.endsWith('.localhost')) return true
  if (METADATA_HOSTNAMES.has(host)) return true
  if (host.startsWith('instance-data.') && host.endsWith('.compute.internal')) {
    return true
  }
  if (isIPv4(host)) {
    return METADATA_IPV4.has(host) || isLoopbackOrLinkLocalV4(host.split('.').map(Number))
  }
  if (!isIPv6(host)) return false
  const bytes = ipBytes(host)
  if (bytes === undefined) return true
  if (isLocalUseNat64(bytes)) return true
  if (bytes.every(b => b === 0)) return true
  if (bytes.slice(0, 15).every(b => b === 0) && bytes[15] === 1) return true
  if (METADATA_IPV6.has(String(bytes))) return true
  if (bytes[0] === 0xfe && (bytes[1] ?? 0) >= 0x80 && (bytes[1] ?? 0) <= 0xbf) {
    return true
  }
  return embeddedIPv4(bytes).some(
    v4 => isLoopbackOrLinkLocalV4(v4) || METADATA_IPV4.has(v4.join('.')),
  )
}

export function isAllowedArchiveUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && !isDisallowedArchiveHost(parsed.hostname)
  } catch {
    return false
  }
}

const ROUTING_HEADERS = new Set([
  'host',
  'cookie',
  'forwarded',
  'x-real-ip',
  'x-client-ip',
  'true-client-ip',
  'client-ip',
  'cf-connecting-ip',
  'fastly-client-ip',
  'x-originating-ip',
  'x-remote-ip',
  'x-remote-addr',
  'x-cluster-client-ip',
  'connection',
  'upgrade',
  'transfer-encoding',
  'content-length',
  'te',
  'trailer',
  'expect',
  'via',
])
const ROUTING_HEADER_PREFIXES = ['x-forwarded-', 'x-original-', 'proxy-']

/** Headers a catalog entry may not set: Claude Code drops them at download time. */
export function isRoutingHeader(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '-')
  return (
    ROUTING_HEADERS.has(normalized) ||
    ROUTING_HEADER_PREFIXES.some(prefix => normalized.startsWith(prefix))
  )
}
