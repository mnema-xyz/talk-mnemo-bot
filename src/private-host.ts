// Decides whether a plain http:// URL points at a clearly private network,
// where sending a token unencrypted is an accepted risk (a Docker network, a
// home LAN). Public hostnames and public IPs are never "private" here.

const PRIVATE_SUFFIXES = ['.local', '.internal', '.lan', '.home.arpa']

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return (
    a === 127 || // loopback
    a === 10 || // RFC 1918
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
    (a === 169 && b === 254) // link-local
  )
}

function isPrivateIPv6(host: string): boolean {
  // URL#hostname keeps the brackets and writes the address in lower case.
  const ip = host.slice(1, -1)
  if (ip === '::1') return true
  const first = ip.split(':')[0] ?? ''
  if (first === '') return false
  const n = Number.parseInt(first, 16)
  return (n & 0xfe00) === 0xfc00 || (n & 0xffc0) === 0xfe80 // ULA fc00::/7, link-local fe80::/10
}

/** True when `host` (a URL hostname) is loopback, a private IP, a one-label
 * name such as a Docker service, or ends in .local/.internal/.lan/.home.arpa. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host.startsWith('[')) return isPrivateIPv6(host)
  if (/^[\d.]+$/.test(host)) return isPrivateIPv4(host)
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (!host.includes('.')) return host !== ''
  return PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))
}

/** True for an http: URL; the scheme is compared after URL parsing, so HTTP:// and Http:// count too. */
export function isHttpUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    return new URL(url).protocol === 'http:'
  } catch {
    return false
  }
}

/** Whether `url` is plain http:// to a private host (as opposed to https or a public host). */
export function isPrivateHttp(url: string | undefined): boolean {
  return isHttpUrl(url) && isPrivateHost(new URL(url as string).hostname)
}

/** Whether the SDK Client may talk plain http:// to `url`: only to a private host, or anywhere with the explicit opt-in. */
export function clientAllowInsecure(url: string, allowInsecureHttp: boolean): boolean {
  return isHttpUrl(url) && (isPrivateHttp(url) || allowInsecureHttp)
}
