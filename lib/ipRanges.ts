/**
 * Special-use address and name checks for the SSRF guard. A regex
 * denylist misses forms like `localhost.`, IPv4-compatible / NAT64
 * IPv6, and carrier-grade NAT (100.64.0.0/10 holds cloud metadata on
 * some providers). This does proper CIDR math instead.
 *
 * Sources: IANA IPv4/IPv6 Special-Purpose Address Registries, plus
 * reserved/internal DNS suffixes.
 */

import net from "node:net";

/** [network, prefix length] — IPv4 ranges that are never a public store. */
const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT (incl. 100.100.100.200 metadata)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (incl. 169.254.169.254 metadata)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

/** IPv6 ranges that are never a public store. */
const V6_BLOCKED: [string, number][] = [
  ["::", 96], // unspecified, loopback, IPv4-compatible (::7f00:1)
  ["::ffff:0:0", 96], // IPv4-mapped — the embedded v4 is checked separately
  ["64:ff9b::", 96], // NAT64 well-known prefix
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard-only
  ["2001::", 23], // IETF protocol assignments (incl. Teredo)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 (embeds arbitrary IPv4)
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
];

/** DNS names that only ever mean "something internal". */
const INTERNAL_SUFFIXES = ["localhost", "local", "localdomain", "internal", "intranet", "lan", "home.arpa", "corp"];

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

function inV4(ip: string, [net4, bits]: [string, number]): boolean {
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (~0 << (32 - bits)) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(net4) & mask);
}

/** Expand an IPv6 address (any valid textual form) to a 128-bit bigint. */
function v6ToBigInt(ip: string): bigint {
  let s = ip;
  // Trailing dotted IPv4 (e.g. ::ffff:1.2.3.4) → two hex groups.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const n = v4ToInt(dotted[1]);
    s = s.slice(0, -dotted[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  // BigInt() calls, not literals: tsconfig targets ES2017.
  return groups.reduce((acc, g) => (acc << BigInt(16)) + BigInt(parseInt(g || "0", 16)), BigInt(0));
}

function inV6(ip: bigint, [net6, bits]: [string, number]): boolean {
  const shift = BigInt(128 - bits);
  return ip >> shift === v6ToBigInt(net6) >> shift;
}

export function isBlockedIp(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return V4_BLOCKED.some((r) => inV4(ip, r));
  if (kind === 6) {
    const n = v6ToBigInt(ip);
    if (inV6(n, ["::ffff:0:0", 96])) {
      const v4 = Number(n & BigInt(0xffffffff));
      return isBlockedIp([v4 >>> 24, (v4 >>> 16) & 255, (v4 >>> 8) & 255, v4 & 255].join("."));
    }
    return V6_BLOCKED.some((r) => inV6(n, r));
  }
  return false;
}

/**
 * True when a URL hostname (or a resolved IP) may be a public store.
 * Normalises brackets and trailing dots first: `localhost.` and
 * `[::1]` are the same hosts as `localhost` and `::1`.
 */
export function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return false;
  if (net.isIP(h)) return !isBlockedIp(h);
  if (!h.includes(".")) return false; // single-label names are internal by definition
  return !INTERNAL_SUFFIXES.some((suffix) => h === suffix || h.endsWith(`.${suffix}`));
}
