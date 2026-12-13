/*
 * Inkrementelles SHA-1 in reinem JavaScript.
 * Wird gebraucht, weil crypto.subtle nur in "Secure Contexts" (HTTPS) existiert
 * und außerdem nicht inkrementell arbeitet (große Videodateien!).
 */
(function (root) {
  'use strict';

  function Sha1() {
    this.h0 = 0x67452301; this.h1 = 0xefcdab89; this.h2 = 0x98badcfe;
    this.h3 = 0x10325476; this.h4 = 0xc3d2e1f0;
    this.buf = new Uint8Array(64);
    this.bufLen = 0;
    this.total = 0; // Bytes
    this.w = new Int32Array(80);
  }

  Sha1.prototype._block = function (d, o) {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = o + i * 4;
      w[i] = (d[j] << 24) | (d[j + 1] << 16) | (d[j + 2] << 8) | d[j + 3];
    }
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = this.h0, b = this.h1, c = this.h2, e2 = this.h3, e = this.h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & e2); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ e2; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & e2) | (c & e2); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ e2; k = 0xca62c1d6; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = e2; e2 = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    this.h0 = (this.h0 + a) | 0; this.h1 = (this.h1 + b) | 0; this.h2 = (this.h2 + c) | 0;
    this.h3 = (this.h3 + e2) | 0; this.h4 = (this.h4 + e) | 0;
  };

  Sha1.prototype.update = function (data) {
    const d = data instanceof Uint8Array ? data : new Uint8Array(data);
    let i = 0;
    const n = d.length;
    this.total += n;
    if (this.bufLen > 0) {
      while (i < n && this.bufLen < 64) this.buf[this.bufLen++] = d[i++];
      if (this.bufLen === 64) { this._block(this.buf, 0); this.bufLen = 0; }
    }
    for (; i + 64 <= n; i += 64) this._block(d, i);
    while (i < n) this.buf[this.bufLen++] = d[i++];
    return this;
  };

  Sha1.prototype.hex = function () {
    const bits = this.total * 8;
    const pad = new Uint8Array(((this.bufLen < 56 ? 56 : 120) - this.bufLen) + 8);
    pad[0] = 0x80;
    const hi = Math.floor(bits / 0x100000000), lo = bits >>> 0;
    const L = pad.length;
    pad[L - 8] = hi >>> 24; pad[L - 7] = hi >>> 16; pad[L - 6] = hi >>> 8; pad[L - 5] = hi;
    pad[L - 4] = lo >>> 24; pad[L - 3] = lo >>> 16; pad[L - 2] = lo >>> 8; pad[L - 1] = lo;
    const total = this.total;
    this.update(pad);
    this.total = total;
    const hx = (v) => (v >>> 0).toString(16).padStart(8, '0');
    return hx(this.h0) + hx(this.h1) + hx(this.h2) + hx(this.h3) + hx(this.h4);
  };

  root.Sha1 = Sha1;
})(typeof self !== 'undefined' ? self : this);
