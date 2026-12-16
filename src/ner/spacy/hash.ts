/** The hash functions spaCy and thinc use, so word attributes land on the same embedding rows. */

const MASK64 = (1n << 64n) - 1n;
const M = 0xc6a4a7935bd1e995n;
const R = 47n;
const enc = new TextEncoder();

/** MurmurHash64A with seed 1 over the UTF-8 bytes: spaCy's `hash_string`. Returns an unsigned 64-bit value. */
export function hashString(s: string): bigint {
  const b = enc.encode(s);
  const len = b.length;
  let h = (1n ^ (BigInt(len) * M)) & MASK64;
  const nblocks = len >> 3;
  for (let i = 0; i < nblocks; i++) {
    let k = 0n;
    for (let j = 7; j >= 0; j--) k = (k << 8n) | BigInt(b[i * 8 + j]);
    k = (k * M) & MASK64;
    k ^= k >> R;
    k = (k * M) & MASK64;
    h ^= k;
    h = (h * M) & MASK64;
  }
  const tail = len & 7;
  if (tail) {
    const base = nblocks * 8;
    for (let j = tail - 1; j >= 0; j--) h ^= BigInt(b[base + j]) << BigInt(8 * j);
    h = (h * M) & MASK64;
  }
  h ^= h >> R;
  h = (h * M) & MASK64;
  h ^= h >> R;
  return h;
}

/** thinc's `ops.hash(ids, seed)` for one 64-bit key: four unsigned 32-bit hash values. */
export function embedKeys(val: bigint, seed: number): [number, number, number, number] {
  const s = BigInt(seed);
  let h1 = val;
  h1 = (h1 * 0x87c37b91114253d5n) & MASK64;
  h1 = ((h1 << 31n) | (h1 >> 33n)) & MASK64;
  h1 = (h1 * 0x4cf5ad432745937fn) & MASK64;
  h1 ^= s;
  h1 ^= 8n;
  let h2 = s ^ 8n;
  h1 = (h1 + h2) & MASK64;
  h2 = (h2 + h1) & MASK64;
  h1 ^= h1 >> 33n;
  h1 = (h1 * 0xff51afd7ed558ccdn) & MASK64;
  h1 ^= h1 >> 33n;
  h1 = (h1 * 0xc4ceb9fe1a85ec53n) & MASK64;
  h1 ^= h1 >> 33n;
  h2 ^= h2 >> 33n;
  h2 = (h2 * 0xff51afd7ed558ccdn) & MASK64;
  h2 ^= h2 >> 33n;
  h2 = (h2 * 0xc4ceb9fe1a85ec53n) & MASK64;
  h2 ^= h2 >> 33n;
  h1 = (h1 + h2) & MASK64;
  h2 = (h2 + h1) & MASK64;
  return [Number(h1 & 0xffffffffn), Number(h1 >> 32n), Number(h2 & 0xffffffffn), Number(h2 >> 32n)];
}
