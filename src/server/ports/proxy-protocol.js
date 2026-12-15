// The PROXY protocol (version 2, its binary form: haproxy.org/download/1.8/doc/proxy-protocol.txt): the header a proxy
// writes before a connection's own bytes, by which the server behind it learns whose connection it is. Read on the other
// side by a Minecraft server's plugin (docs/browser-ports.md, "Minecraft ports", "The players' real address").
import net from 'node:net';

const SIGNATURE = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);
const LOOPBACK = { 4: Buffer.from([127, 0, 0, 1]), 16: Buffer.from([...Array(15).fill(0), 1]) };

/** An IP address's bytes (4, or 16 — an IPv4 one written in IPv6 is the IPv4 one), or null when it is not one. */
function addressBytes(text) {
  if (net.isIPv4(text)) return Buffer.from(text.split('.').map(Number));
  if (!net.isIPv6(text) || text.includes('%')) return null;
  // (URL writes every form of one — zeros left out or not, an IPv4 tail — the same way: words in hexadecimal, one `::`)
  const [head, tail] = new URL(`http://[${text}]/`).hostname.slice(1, -1).split('::').map((half) => half.split(':').filter(Boolean));
  const words = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  const bytes = Buffer.from(words.map((w) => w.padStart(4, '0')).join(''), 'hex');
  return bytes.readUInt32BE(8) === 0xffff && !bytes.readBigUInt64BE(0) ? bytes.subarray(12) : bytes;
}

/**
 * The header of a connection made for `address`:`port` to this machine's `target` port, or null when that address says
 * nothing (not an IP address, or this machine's own: a request no front proxy passed on).
 */
export function proxyHeader(address, port, target) {
  const source = addressBytes(String(address ?? ''));
  if (!source || (source.length === 4 ? source[0] === 127 : source.equals(LOOPBACK[16]))) return null;
  const ports = Buffer.alloc(4); ports.writeUInt16BE(port, 0); ports.writeUInt16BE(target, 2);
  const body = Buffer.concat([source, LOOPBACK[source.length], ports]);
  // (version 2, command PROXY; TCP over IPv4 or IPv6; the length of what follows)
  return Buffer.concat([SIGNATURE, Buffer.from([0x21, source.length === 4 ? 0x11 : 0x21, 0, body.length]), body]);
}
