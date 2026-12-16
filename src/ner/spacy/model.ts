/**
 * The spaCy en_core_web_md named-entity recogniser, run in plain TypeScript:
 * hash embeddings + static word vectors -> 4-layer window CNN -> transition-based decoder with BILUO moves.
 * The weights come from tools/export_spacy.py. Same arithmetic as spaCy 3.8 / thinc 8.
 */
import { embedKeys } from "./hash";
import { Tokenizer, allSpace, prefixOf, suffixOf, wordShape } from "./tokenizer";
import type { TokenizerData } from "./tokenizer";

export interface SpacyFiles {
  manifest: {
    arrays: Record<string, { shape: number[]; offset: number }>;
    constants: { seeds: number[]; rows: number[]; width: number; windowDepth: number; nP: number; nF: number; hidden: number; lowerP: number };
    actions: string[];
    vectors: { rows: number; dim: number; keys: number; dtype?: "f16"; file?: string };
  };
  weights: ArrayBuffer;
  vectors: ArrayBuffer;
  vectorKeys: ArrayBuffer;
  tokenizer: TokenizerData;
}

export interface Entity {
  start: number;
  end: number;
  label: string;
}

/** 16-bit floats (half the download) back to 32-bit for the arithmetic. The largest error on the word vectors is 0.0014. */
function halfToFloat(buf: ArrayBuffer): Float32Array {
  const h = new Uint16Array(buf), out = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) {
    const x = h[i], e = (x >> 10) & 31, m = x & 1023, sign = x & 0x8000 ? -1 : 1;
    out[i] = e === 0 ? sign * m * 2 ** -24 : e === 31 ? (m ? NaN : sign * Infinity) : sign * (1 + m / 1024) * 2 ** (e - 15);
  }
  return out;
}

type Move = "B" | "I" | "L" | "U" | "O";

export class SpacyNer {
  private tk: Tokenizer;
  private w: Record<string, Float32Array> = {};
  private vecData: Float32Array;
  private keyWords: Uint32Array; // lo, hi pairs, sorted by the 64-bit key
  private keyRows: Uint16Array;
  private nKeys: number;
  private moves: Move[];
  private labels: string[];
  private seeds: number[];
  private rows: number[];
  private rowCache: Map<string, Int32Array>[];
  private rowOf = new Map<string, number>();

  constructor(f: SpacyFiles) {
    this.tk = new Tokenizer(f.tokenizer);
    const m = f.manifest;
    for (const [name, a] of Object.entries(m.arrays)) {
      const len = a.shape.reduce((x, y) => x * y, 1);
      this.w[name] = new Float32Array(f.weights, a.offset, len);
    }
    this.vecData = m.vectors.dtype === "f16" ? halfToFloat(f.vectors) : new Float32Array(f.vectors);
    this.nKeys = m.vectors.keys;
    this.keyWords = new Uint32Array(f.vectorKeys, 0, this.nKeys * 2);
    this.keyRows = new Uint16Array(f.vectorKeys, this.nKeys * 8, this.nKeys);
    this.moves = m.actions.map((a) => (a === "O" ? "O" : (a[0] as Move)));
    this.labels = m.actions.map((a) => (a === "O" ? "" : a.slice(2)));
    this.seeds = m.constants.seeds;
    this.rows = m.constants.rows;
    this.rowCache = this.seeds.map(() => new Map());
  }

  /** Row of the static vector table for a word id (a 64-bit key), or -1. */
  private vectorRow(id: bigint): number {
    const lo = Number(id & 0xffffffffn);
    const hi = Number(id >> 32n);
    let a = 0;
    let b = this.nKeys - 1;
    while (a <= b) {
      const mid = (a + b) >> 1;
      const klo = this.keyWords[mid * 2];
      const khi = this.keyWords[mid * 2 + 1];
      if (khi === hi && klo === lo) return this.keyRows[mid];
      if (khi < hi || (khi === hi && klo < lo)) a = mid + 1;
      else b = mid - 1;
    }
    return -1;
  }

  private embedRows(attr: number, str: string): Int32Array {
    const cache = this.rowCache[attr];
    let r = cache.get(str);
    if (!r) {
      const keys = embedKeys(this.tk.strId(str), this.seeds[attr]);
      r = Int32Array.from(keys.map((k) => k % this.rows[attr]));
      cache.set(str, r);
    }
    return r;
  }

  /** Maxout over nP pieces followed by layer norm: (n x nI) -> (n x 96) */
  private mixLayer(x: Float32Array, n: number, nI: number, idx: number): Float32Array {
    const W = this.w[`mix${idx}.W`];
    const b = this.w[`mix${idx}.b`];
    const G = this.w[`mix${idx}.G`];
    const beta = this.w[`mix${idx}.beta`];
    const nO = 96;
    const nP = 3;
    const out = new Float32Array(n * nO);
    for (let t = 0; t < n; t++) {
      const xo = t * nI;
      const yo = t * nO;
      for (let o = 0; o < nO; o++) {
        let best = -Infinity;
        for (let p = 0; p < nP; p++) {
          let s = b[o * nP + p];
          const wo = (o * nP + p) * nI;
          for (let i = 0; i < nI; i++) s += W[wo + i] * x[xo + i];
          if (s > best) best = s;
        }
        out[yo + o] = best;
      }
      let mean = 0;
      for (let o = 0; o < nO; o++) mean += out[yo + o];
      mean /= nO;
      let v = 0;
      for (let o = 0; o < nO; o++) v += (out[yo + o] - mean) ** 2;
      const inv = 1 / Math.sqrt(v / nO + 1e-8);
      for (let o = 0; o < nO; o++) out[yo + o] = (out[yo + o] - mean) * inv * G[o] + beta[o];
    }
    return out;
  }

  /** Token vectors for the NER's lower layer: (n x 64) */
  private tok2vec(texts: string[], norms: string[]): Float32Array {
    const n = texts.length;
    const width = 96;
    const x0 = new Float32Array(n * 480);
    const E = [0, 1, 2, 3].map((i) => this.w[`embed${i}.E`]);
    const SW = this.w["static.W"];
    const dim = 300;
    for (let t = 0; t < n; t++) {
      const text = texts[t];
      const strs = [norms[t], prefixOf(text), suffixOf(text), wordShape(text)];
      for (let a = 0; a < 4; a++) {
        const rows = this.embedRows(a, strs[a]);
        const base = t * 480 + a * width;
        for (let k = 0; k < 4; k++) {
          const eo = rows[k] * width;
          for (let j = 0; j < width; j++) x0[base + j] += E[a][eo + j];
        }
      }
      let row = this.rowOf.get(text);
      if (row === undefined) {
        row = this.vectorRow(this.tk.strId(text));
        this.rowOf.set(text, row);
      }
      if (row >= 0) {
        const vo = row * dim;
        for (let o = 0; o < width; o++) {
          let s = 0;
          const wo = o * dim;
          for (let k = 0; k < dim; k++) s += SW[wo + k] * this.vecData[vo + k];
          x0[t * 480 + 384 + o] = s;
        }
      }
    }
    let x = this.mixLayer(x0, n, 480, 0);
    for (let layer = 1; layer <= 4; layer++) {
      const win = new Float32Array(n * 288);
      for (let t = 0; t < n; t++) {
        const o = t * 288;
        if (t > 0) win.set(x.subarray((t - 1) * width, t * width), o);
        win.set(x.subarray(t * width, (t + 1) * width), o + width);
        if (t < n - 1) win.set(x.subarray((t + 1) * width, (t + 2) * width), o + 2 * width);
      }
      const y = this.mixLayer(win, n, 288, layer);
      for (let i = 0; i < y.length; i++) y[i] += x[i];
      x = y;
    }
    // projection 96 -> 64
    const PW = this.w["proj.W"];
    const Pb = this.w["proj.b"];
    const out = new Float32Array(n * 64);
    for (let t = 0; t < n; t++) {
      for (let o = 0; o < 64; o++) {
        let s = Pb[o];
        for (let i = 0; i < width; i++) s += PW[o * width + i] * x[t * width + i];
        out[t * 64 + o] = s;
      }
    }
    return out;
  }

  /** Run the recogniser; returns entities with character offsets and the spaCy label (PERSON, ORG, GPE, DATE...). */
  recognize(text: string): Entity[] {
    const toks = this.tk.tokenize(text);
    const n = toks.length;
    if (!n) return [];
    const tv = this.tok2vec(toks.map((t) => t.text), toks.map((t) => t.norm));
    // lower layer: Yf[t][f][o][p] = sum_i W[f][o][p][i] * tokvec[t][i]
    const nF = 3, nO = 64, nP = 2, nI = 64;
    const LW = this.w["lower.W"];
    const Yf = new Float32Array(n * nF * nO * nP);
    const fStride = nO * nP;
    for (let t = 0; t < n; t++) {
      for (let r = 0; r < nF * fStride; r++) {
        let s = 0;
        const wo = r * nI;
        for (let i = 0; i < nI; i++) s += LW[wo + i] * tv[t * nI + i];
        Yf[t * nF * fStride + r] = s;
      }
    }
    const pad = this.w["lower.pad"];
    const lb = this.w["lower.b"];
    const UW = this.w["upper.W"];
    const Ub = this.w["upper.b"];
    const nC = this.moves.length;
    const spaceTok = toks.map((t) => allSpace(t.text));
    const ents: Entity[] = [];
    const hidden = new Float32Array(nO);
    const sv = new Float32Array(nO * nP);
    const scores = new Float32Array(nC);
    let i = 0;
    let open = false;
    let entStart = -1;
    let entLabel = "";
    while (i < n) {
      const ids = [i, open ? entStart : -1, open ? i - 1 : -1];
      sv.set(lb);
      for (let f = 0; f < nF; f++) {
        const src = ids[f] < 0 ? pad : Yf;
        const off = ids[f] < 0 ? f * fStride : (ids[f] * nF + f) * fStride;
        for (let k = 0; k < fStride; k++) sv[k] += src[off + k];
      }
      for (let o = 0; o < nO; o++) hidden[o] = Math.max(sv[o * nP], sv[o * nP + 1]);
      const bufLen = n - i;
      let best = -1;
      for (let c = 0; c < nC; c++) {
        const mv = this.moves[c];
        let valid: boolean;
        const lab = this.labels[c];
        if (mv === "B") valid = !open && bufLen >= 2 && lab !== "" && !spaceTok[i];
        else if (mv === "I") valid = open && bufLen >= 2 && lab !== "" && entLabel === lab;
        else if (mv === "L") valid = open && lab !== "" && entLabel === lab;
        else if (mv === "U") valid = lab !== "" && !open && !spaceTok[i];
        else valid = !open;
        if (!valid) continue;
        let s = Ub[c];
        const wo = c * nO;
        for (let k = 0; k < nO; k++) s += UW[wo + k] * hidden[k];
        scores[c] = s;
        if (best < 0 || s > scores[best]) best = c;
      }
      if (best < 0) break; // no legal move: cannot happen with these rules
      const mv = this.moves[best];
      const lab = this.labels[best];
      if (mv === "B") {
        open = true;
        entStart = i;
        entLabel = lab;
      } else if (mv === "L") {
        ents.push({ start: toks[entStart].start, end: toks[i].end, label: entLabel });
        open = false;
      } else if (mv === "U") ents.push({ start: toks[i].start, end: toks[i].end, label: lab });
      i++;
    }
    return ents;
  }
}
