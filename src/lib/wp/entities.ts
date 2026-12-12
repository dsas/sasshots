const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/**
 * Decodes the named (`&amp; &lt; &gt; &quot; &apos; &nbsp;`) and numeric
 * (`&#39;`, `&#x2019;`) entities WordPress puts in REST tag names. Anything
 * else, including out-of-range code points, is left as written. One pass, so
 * `&amp;lt;` becomes `&lt;`, not `<`.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
    const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16);
    const isSurrogate = code >= 0xd800 && code <= 0xdfff;
    if (!Number.isFinite(code) || code > 0x10ffff || isSurrogate) return whole;
    return String.fromCodePoint(code);
  });
}
