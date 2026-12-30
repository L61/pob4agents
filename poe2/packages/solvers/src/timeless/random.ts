// SPDX-License-Identifier: GPL-3.0-only
// PoE2's TinyMT32 variant. See the two independent descriptions in ATTRIBUTION.md.
// Present the four words in rotating order while seeding. Both key lengths use
// eight additive and four XOR mixes, so the ring ends at the original offset.
const MAT1 = 0x8f7011ee;
const MAT2 = 0xfc78ff1f;
const TMAT = 0x3793fdff;
const RANGE = 2 ** 32;

export class TimelessRandom {
  private a = 0;
  private b = 0;
  private c = 0;
  private d = 0;

  reset(first: number, second: number, third: number, slot?: number): void {
    let a = 0,
      b = MAT1 | 0,
      c = MAT2 | 0,
      d = TMAT | 0;
    // The final zero in the five-word key affects its length, even for socket zero.
    const length = slot === undefined ? 3 : 5;
    for (let i = 0; i < 8; i++) {
      const z = a ^ b ^ d;
      const mix = Math.imul(z ^ (z >>> 27), 1664525);
      const key =
        i === 0
          ? length
          : i === 1
            ? first
            : i === 2
              ? second
              : i === 3
                ? third
                : i === 4
                  ? (slot ?? 0)
                  : 0;
      const value = (mix + (i & 3) + key) | 0;
      a = (b + mix) | 0;
      b = (c + value) | 0;
      c = d;
      d = value;
    }
    for (let i = 0; i < 4; i++) {
      const z = (a + b + d) | 0;
      const mix = Math.imul(z ^ (z >>> 27), 1566083941);
      const value = (mix - i) | 0;
      a = b ^ mix;
      b = c ^ value;
      c = d;
      d = value;
    }
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    for (let i = 0; i < 8; i++) this.advance();
  }

  private advance(): void {
    const y = this.d ^ (this.d << 1);
    const x = (this.a & 0x7fffffff) ^ this.b ^ this.c;
    const v = x ^ (x >>> 1) ^ y;
    this.a = this.b;
    this.b = this.c ^ (v & 1 ? MAT1 : 0);
    this.c = y ^ (v << 10) ^ (v & 1 ? MAT2 : 0);
    this.d = v;
  }

  word(): number {
    this.advance();
    const mix = (this.a + (this.c >>> 8)) | 0;
    return (this.d ^ mix ^ (mix & 1 ? TMAT : 0)) >>> 0;
  }

  // A rejected word consumes a draw. Replacing this with plain modulo gives rare
  // incorrect seeds even when all small example fixtures happen to pass.
  below(n: number, limit = RANGE - (RANGE % n)): number {
    if (n <= 1) return 0;
    let word = this.word();
    while (word >= limit) word = this.word();
    return word % n;
  }
}
