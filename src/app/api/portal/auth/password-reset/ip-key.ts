// Per IP limit key for the password reset route only. Other routes keep using
// the address exactly as the shared limiter receives it.
//
//  - IPv4: counted per address, unchanged.
//  - IPv6: counted per /64 network, so one caller rotating addresses inside
//    its own /64 cannot get a fresh allowance for each address. Compressed
//    forms, leading zeros and upper case all give the same key.
//  - IPv4-mapped IPv6 (::ffff:a.b.c.d): counted as that IPv4 address.
//  - Anything that is not a valid address keeps its current behaviour: the
//    trimmed header value is the key, exactly as before.

function parseIpv4(s: string): number[] | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^[0-9]{1,3}$/.test(p)) return null;
    if (p.length > 1 && p.startsWith("0")) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** Eight 16 bit groups, or null when the text is not a valid IPv6 address. */
function parseIpv6(input: string): number[] | null {
  let s = input.toLowerCase();
  if (!s.includes(":") || !/^[0-9a-f:.]+$/.test(s)) return null;
  // A trailing dotted IPv4 part stands for the last two groups.
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(":");
  const last = s.slice(lastColon + 1);
  if (last.includes(".")) {
    const v4 = parseIpv4(last);
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    // Keep a "::" that ends right before the IPv4 part; otherwise drop the ":".
    const prefix = s.slice(0, lastColon + 1);
    s = prefix.endsWith("::") ? prefix : prefix.slice(0, -1);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = toGroups(halves[0]);
  if (!head) return null;
  if (halves.length === 1) {
    const all = [...head, ...tail];
    return all.length === 8 ? all : null;
  }
  const rest = toGroups(halves[1]);
  if (!rest) return null;
  const known = head.length + rest.length + tail.length;
  if (known >= 8) return null; // "::" must stand for at least one zero group
  return [...head, ...Array<number>(8 - known).fill(0), ...rest, ...tail];
}

export function resetIpLimitKey(ip: string): string {
  const s = ip.trim();
  if (parseIpv4(s)) return s;
  const g = parseIpv6(s);
  if (!g) return s;
  const mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  if (mapped) return `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}
