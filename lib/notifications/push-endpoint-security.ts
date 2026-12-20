import dns from 'dns';
import https from 'https';
import net from 'net';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type PushDnsResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface PushEndpointValidationResult {
  valid: boolean;
  normalizedEndpoint?: string;
  hostname?: string;
  addresses?: ResolvedAddress[];
  errorCode?: string;
  error?: string;
}

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.arpa',
  '.home.arpa',
];

const BLOCKED_EXACT_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result;
}

function inIpv4Cidr(ipNum: number, baseStr: string, prefixLen: number): boolean {
  const base = ipv4ToUint32(baseStr);
  if (base === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) === (base & mask);
}

function parseIpv6Hextets(raw: string): number[] | null {
  let ip = raw.toLowerCase();
  if (ip.includes('%')) return null;

  // Handle dotted IPv4 tail inside IPv6 (e.g., ::ffff:127.0.0.1 or 64:ff9b::10.0.0.1)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4Part = ip.slice(lastColon + 1);
    const v4Num = ipv4ToUint32(v4Part);
    if (v4Num === null) return null;
    const hi = ((v4Num >>> 16) & 0xffff).toString(16);
    const lo = (v4Num & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = ip.split('::');
  if (dblParts.length > 2) return null;

  const parseSegment = (seg: string): number[] | null => {
    if (!seg) return [];
    const tokens = seg.split(':');
    const nums: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      nums.push(parseInt(tok, 16));
    }
    return nums;
  };

  if (dblParts.length === 1) {
    const full = parseSegment(dblParts[0]);
    return full && full.length === 8 ? full : null;
  }

  const left = parseSegment(dblParts[0]);
  const right = parseSegment(dblParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

export function isBlockedIpAddress(rawIp: string): { blocked: boolean; reason?: string } {
  const cleaned = String(rawIp || '').trim().replace(/^\[(.*)\]$/, '$1');
  if (!cleaned) {
    return { blocked: true, reason: 'Empty IP address.' };
  }
  if (cleaned.includes('%')) {
    return { blocked: true, reason: 'Scoped IPv6 zone identifier is not allowed.' };
  }

  const family = net.isIP(cleaned);
  if (family === 4) {
    const num = ipv4ToUint32(cleaned);
    if (num === null) return { blocked: true, reason: 'Malformed IPv4 address.' };

    const blockedRanges: Array<[string, number, string]> = [
      ['0.0.0.0', 8, 'unspecified/current network'],
      ['10.0.0.0', 8, 'RFC1918 private network'],
      ['100.64.0.0', 10, 'CGNAT shared address space'],
      ['127.0.0.0', 8, 'loopback'],
      ['169.254.0.0', 16, 'link-local / metadata service'],
      ['172.16.0.0', 12, 'RFC1918 private network'],
      ['192.0.0.0', 24, 'IETF protocol assignment'],
      ['192.0.2.0', 24, 'TEST-NET-1 documentation range'],
      ['192.88.99.0', 24, '6to4 relay anycast'],
      ['192.168.0.0', 16, 'RFC1918 private network'],
      ['198.18.0.0', 15, 'network benchmarking range'],
      ['198.51.100.0', 24, 'TEST-NET-2 documentation range'],
      ['203.0.113.0', 24, 'TEST-NET-3 documentation range'],
      ['224.0.0.0', 4, 'multicast'],
      ['240.0.0.0', 4, 'reserved / broadcast'],
    ];

    for (const [base, prefix, label] of blockedRanges) {
      if (inIpv4Cidr(num, base, prefix)) {
        return { blocked: true, reason: `IPv4 address ${cleaned} falls in blocked ${label} (${base}/${prefix}).` };
      }
    }
    return { blocked: false };
  }

  if (family === 6) {
    const hextets = parseIpv6Hextets(cleaned);
    if (!hextets) {
      return { blocked: true, reason: 'Malformed IPv6 address.' };
    }

    const isAllZero = hextets.every((h) => h === 0);
    if (isAllZero) {
      return { blocked: true, reason: 'IPv6 unspecified address (::) is blocked.' };
    }
    if (hextets.slice(0, 7).every((h) => h === 0) && hextets[7] === 1) {
      return { blocked: true, reason: 'IPv6 loopback address (::1) is blocked.' };
    }
    // IPv4-mapped IPv6 (::ffff:0:0/96) and IPv4-compatible (::/96)
    if (hextets.slice(0, 5).every((h) => h === 0) && (hextets[5] === 0xffff || hextets[5] === 0)) {
      return { blocked: true, reason: 'IPv4-mapped or IPv4-compatible IPv6 address is blocked.' };
    }
    // IPv4-translated / NAT64 well-known & local prefixes (64:ff9b::/96, 64:ff9b:1::/48)
    if (hextets[0] === 0x0064 && (hextets[1] === 0xff9b)) {
      return { blocked: true, reason: 'NAT64 embedded IPv4 address is blocked.' };
    }
    // Unique-local IPv6 (fc00::/7)
    if ((hextets[0] & 0xfe00) === 0xfc00) {
      return { blocked: true, reason: 'IPv6 unique-local address (fc00::/7) is blocked.' };
    }
    // Link-local unicast (fe80::/10)
    if ((hextets[0] & 0xffc0) === 0xfe80) {
      return { blocked: true, reason: 'IPv6 link-local address (fe80::/10) is blocked.' };
    }
    // Site-local deprecated (fec0::/10)
    if ((hextets[0] & 0xffc0) === 0xfec0) {
      return { blocked: true, reason: 'IPv6 site-local address (fec0::/10) is blocked.' };
    }
    // Multicast (ff00::/8)
    if ((hextets[0] & 0xff00) === 0xff00) {
      return { blocked: true, reason: 'IPv6 multicast address (ff00::/8) is blocked.' };
    }
    // Discard prefix (100::/64)
    if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) {
      return { blocked: true, reason: 'IPv6 discard address (100::/64) is blocked.' };
    }
    // Documentation prefix (2001:db8::/32)
    if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) {
      return { blocked: true, reason: 'IPv6 documentation address (2001:db8::/32) is blocked.' };
    }
    // 6to4 (2002::/16) embedding an IPv4 address in hextets 1..2
    if (hextets[0] === 0x2002) {
      const embedded = `${(hextets[1] >>> 8) & 0xff}.${hextets[1] & 0xff}.${(hextets[2] >>> 8) & 0xff}.${hextets[2] & 0xff}`;
      const v4Check = isBlockedIpAddress(embedded);
      if (v4Check.blocked) {
        return { blocked: true, reason: `6to4 address embeds blocked IPv4 (${v4Check.reason})` };
      }
    }
    // Teredo (2001::/32)
    if (hextets[0] === 0x2001 && hextets[1] === 0) {
      return { blocked: true, reason: 'Teredo tunneling address (2001::/32) is blocked.' };
    }
    return { blocked: false };
  }

  return { blocked: true, reason: 'Unrecognized IP address family.' };
}

export function validatePushEndpointUrl(rawEndpoint: string): PushEndpointValidationResult {
  const endpointRaw = typeof rawEndpoint === 'string' ? rawEndpoint.trim() : '';
  if (!endpointRaw || endpointRaw.length > 2048) {
    return {
      valid: false,
      errorCode: 'INVALID_ENDPOINT',
      error: 'endpoint must be a non-empty HTTPS URL under 2048 characters.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(endpointRaw);
  } catch {
    return {
      valid: false,
      errorCode: 'INVALID_ENDPOINT',
      error: 'endpoint is not a valid URL.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      errorCode: 'INVALID_ENDPOINT_PROTOCOL',
      error: 'Push subscription endpoint must use HTTPS.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      errorCode: 'INVALID_ENDPOINT_CREDENTIALS',
      error: 'Push subscription endpoint must not contain embedded credentials.',
    };
  }

  if (parsed.port && parsed.port !== '443') {
    return {
      valid: false,
      errorCode: 'UNSAFE_ENDPOINT_PORT',
      error: 'Push subscription endpoint must use standard HTTPS port 443.',
    };
  }

  const rawHost = parsed.hostname.trim().toLowerCase();
  const unbracketed = rawHost.replace(/^\[(.*)\]$/, '$1');
  if (!unbracketed || unbracketed.length > 253 || unbracketed.endsWith('.')) {
    return {
      valid: false,
      errorCode: 'MALFORMED_HOSTNAME',
      error: 'Push subscription endpoint hostname is malformed.',
    };
  }

  if (net.isIP(unbracketed) !== 0) {
    const ipCheck = isBlockedIpAddress(unbracketed);
    if (ipCheck.blocked) {
      return {
        valid: false,
        errorCode: 'SSRF_BLOCKED',
        error: `Push subscription destination IP is not permitted (${ipCheck.reason}).`,
      };
    }
    return {
      valid: true,
      normalizedEndpoint: parsed.toString(),
      hostname: unbracketed,
    };
  }

  if (
    BLOCKED_EXACT_HOSTNAMES.has(unbracketed) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => unbracketed.endsWith(suffix)) ||
    !unbracketed.includes('.')
  ) {
    return {
      valid: false,
      errorCode: 'SSRF_BLOCKED',
      error: 'Internal or single-label hostnames are not permitted for Web Push endpoints.',
    };
  }

  return {
    valid: true,
    normalizedEndpoint: parsed.toString(),
    hostname: unbracketed,
  };
}

export const defaultPushDnsResolver: PushDnsResolver = async (hostname: string) => {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
};

/**
 * Resolves DNS for the subscription endpoint and fails closed unless EVERY resolved address
 * is a safe public routable IP. Prevents private/metadata targets and TOCTOU rebinding when paired
 * with `createPinnedSsrfSafeHttpsAgent()`.
 */
export async function validatePushEndpointWithDns(
  rawEndpoint: string,
  dnsResolver: PushDnsResolver = defaultPushDnsResolver
): Promise<PushEndpointValidationResult> {
  const urlCheck = validatePushEndpointUrl(rawEndpoint);
  if (!urlCheck.valid || !urlCheck.hostname) {
    return urlCheck;
  }

  const hostname = urlCheck.hostname;
  const literalFamily = net.isIP(hostname);
  if (literalFamily === 4 || literalFamily === 6) {
    return {
      ...urlCheck,
      addresses: [{ address: hostname, family: literalFamily }],
    };
  }

  let resolved: ResolvedAddress[];
  try {
    resolved = await dnsResolver(hostname);
  } catch {
    return {
      valid: false,
      errorCode: 'ENDPOINT_DNS_FAILED',
      error: 'Unable to resolve push subscription endpoint hostname.',
    };
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    return {
      valid: false,
      errorCode: 'ENDPOINT_DNS_FAILED',
      error: 'Push subscription endpoint hostname resolved to no IP addresses.',
    };
  }

  const verifiedAddresses: ResolvedAddress[] = [];
  for (const record of resolved) {
    const check = isBlockedIpAddress(record.address);
    if (check.blocked) {
      return {
        valid: false,
        errorCode: 'SSRF_BLOCKED',
        error: `Push subscription hostname resolved to blocked destination (${check.reason}).`,
      };
    }
    const fam = net.isIP(record.address);
    if (fam !== 4 && fam !== 6) {
      return {
        valid: false,
        errorCode: 'SSRF_BLOCKED',
        error: 'Push subscription hostname resolved to an invalid IP format.',
      };
    }
    verifiedAddresses.push({ address: record.address, family: fam });
  }

  return {
    valid: true,
    normalizedEndpoint: urlCheck.normalizedEndpoint,
    hostname,
    addresses: verifiedAddresses,
  };
}

/**
 * Creates a one-shot HTTPS agent pinned strictly to the validated IP addresses returned by
 * `validatePushEndpointWithDns()`. Disables keep-alive pooling and supplies a custom socket `lookup`
 * so Node `https.request()` connects directly to a verified public IP without re-querying DNS,
 * neutralizing DNS rebinding between validation and TCP connection while preserving TLS SNI/hostname checks.
 */
export function createPinnedSsrfSafeHttpsAgent(
  expectedHostname: string,
  validatedAddresses: ResolvedAddress[]
): https.Agent {
  const normalizedExpected = expectedHostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (validatedAddresses.length === 0) {
    throw new Error('Cannot create pinned HTTPS agent without validated addresses.');
  }
  for (const addr of validatedAddresses) {
    const check = isBlockedIpAddress(addr.address);
    if (check.blocked) {
      throw new Error(`Refusing pinned agent for blocked address: ${check.reason}`);
    }
  }

  const agent = new https.Agent({ keepAlive: false });
  const baseCreateConnection = (agent as unknown as {
    createConnection: (options: Record<string, any>, cb?: (...args: any[]) => void) => net.Socket;
  }).createConnection.bind(agent);

  const pinnedLookup = (
    hostname: string,
    opts: any,
    cb?: (...args: any[]) => void
  ) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback !== 'function') return;

    const cleanHost = String(hostname || '').toLowerCase().replace(/^\[(.*)\]$/, '$1');
    if (cleanHost !== normalizedExpected) {
      const err: any = new Error('SSRF hostname mismatch during pinned lookup');
      err.code = 'SSRF_BLOCKED';
      callback(err);
      return;
    }

    const reqFamily = typeof opts === 'object' && opts ? opts.family : undefined;
    const filtered =
      reqFamily === 4 || reqFamily === 6
        ? validatedAddresses.filter((a) => a.family === reqFamily)
        : validatedAddresses;
    const chosenList = filtered.length > 0 ? filtered : validatedAddresses;

    if (typeof opts === 'object' && opts?.all) {
      callback(
        null,
        chosenList.map((a) => ({ address: a.address, family: a.family }))
      );
      return;
    }

    callback(null, chosenList[0].address, chosenList[0].family);
  };

  (agent as unknown as {
    createConnection: (options: Record<string, any>, cb?: (...args: any[]) => void) => net.Socket;
  }).createConnection = (options: Record<string, any>, cb?: (...args: any[]) => void) => {
    const targetPort = Number(options.port || 443);
    if (targetPort !== 443) {
      const err: any = new Error('Blocked non-HTTPS port during push dispatch');
      err.code = 'SSRF_BLOCKED';
      throw err;
    }
    return baseCreateConnection(
      {
        ...options,
        port: 443,
        servername: normalizedExpected,
        lookup: pinnedLookup,
      },
      cb
    );
  };

  return agent;
}
