import { randomBytes } from 'node:crypto';

/**
 * Quantum Approximate Optimization Algorithm, simulated exactly on a classical
 * statevector (no quantum hardware). Practical up to ~14 assets.
 *
 * Problem: pick exactly `budget` assets out of n (binary x) minimising
 *   C(x) = -Σ μ_i x_i + q Σ_ij Σ_ij x_i x_j + λ (Σ x_i - budget)²
 */

export interface Asset {
  symbol: string;
  expectedReturn: number; // e.g. 0.08 = 8%/yr
  volatility: number; // e.g. 0.25
}

export interface QaoaInput {
  assets: Asset[];
  budget: number;
  riskAversion?: number; // q, default 0.5
  correlation?: number; // uniform pairwise correlation, default 0.3
  layers?: number; // p, default 2
}

export interface QaoaResult {
  method: 'QAOA (statevector simulation)';
  qubits: number;
  layers: number;
  angles: { gamma: number[]; beta: number[] };
  expectedCost: number;
  selection: string[];
  weights: Record<string, number>;
  selectionCost: number;
  probabilityOfSelection: number;
  classicalOptimum: { selection: string[]; cost: number };
  approximationRatio: number;
  matchesClassicalOptimum: boolean;
  topStates: { selection: string[]; probability: number; cost: number }[];
  note: string;
}

export function buildCost(input: QaoaInput) {
  const n = input.assets.length;
  const q = input.riskAversion ?? 0.5;
  const rho = input.correlation ?? 0.3;
  const mu = input.assets.map((a) => a.expectedReturn);
  const sig = input.assets.map((a) => a.volatility);
  const cov = (i: number, j: number) => (i === j ? sig[i] ** 2 : rho * sig[i] * sig[j]);
  const lambda = 2 * (Math.max(...mu.map(Math.abs)) + q * Math.max(...sig) ** 2 * n) + 1;
  const N = 1 << n;
  const cost = new Float64Array(N);
  for (let z = 0; z < N; z++) {
    let ret = 0;
    let risk = 0;
    let count = 0;
    for (let i = 0; i < n; i++) {
      if (!((z >> i) & 1)) continue;
      count++;
      ret += mu[i];
      for (let j = 0; j < n; j++) if ((z >> j) & 1) risk += cov(i, j);
    }
    cost[z] = -ret + q * risk + lambda * (count - input.budget) ** 2;
  }
  return cost;
}

/** Runs p QAOA layers and returns the final amplitudes (re, im). */
export function simulate(cost: Float64Array, n: number, gamma: number[], beta: number[]) {
  const N = 1 << n;
  let re = new Float64Array(N).fill(1 / Math.sqrt(N));
  let im = new Float64Array(N);
  for (let l = 0; l < gamma.length; l++) {
    // phase separator e^{-iγC}
    for (let z = 0; z < N; z++) {
      const a = -gamma[l] * cost[z];
      const c = Math.cos(a), s = Math.sin(a);
      const r = re[z], m = im[z];
      re[z] = r * c - m * s;
      im[z] = r * s + m * c;
    }
    // mixer Π e^{-iβX_k}
    const c = Math.cos(beta[l]), s = Math.sin(beta[l]);
    for (let k = 0; k < n; k++) {
      const bit = 1 << k;
      for (let z = 0; z < N; z++) {
        if (z & bit) continue;
        const w = z | bit;
        const r0 = re[z], i0 = im[z], r1 = re[w], i1 = im[w];
        // [c, -is; -is, c]
        re[z] = c * r0 + s * i1;
        im[z] = c * i0 - s * r1;
        re[w] = c * r1 + s * i0;
        im[w] = c * i1 - s * r0;
      }
    }
  }
  return { re, im };
}

function expectation(cost: Float64Array, n: number, gamma: number[], beta: number[]) {
  const { re, im } = simulate(cost, n, gamma, beta);
  let e = 0;
  for (let z = 0; z < cost.length; z++) e += (re[z] ** 2 + im[z] ** 2) * cost[z];
  return e;
}

/** Nelder–Mead on the 2p angles, seeded from a coarse grid. */
function optimiseAngles(cost: Float64Array, n: number, p: number) {
  // normalise so angle ranges are meaningful regardless of cost scale
  let best = { x: [] as number[], f: Infinity };
  for (let g = 0.05; g < Math.PI; g += Math.PI / 12)
    for (let b = 0.05; b < Math.PI / 2; b += Math.PI / 24) {
      const x = [...Array(p).fill(g), ...Array(p).fill(b)];
      const f = expectation(cost, n, x.slice(0, p), x.slice(p));
      if (f < best.f) best = { x, f };
    }
  const dim = 2 * p;
  const fx = (x: number[]) => expectation(cost, n, x.slice(0, p), x.slice(p));
  let simplex = [best.x, ...Array.from({ length: dim }, (_, i) => best.x.map((v, j) => (j === i ? v + 0.15 : v)))].map((x) => ({ x, f: fx(x) }));
  for (let it = 0; it < 120 * dim; it++) {
    simplex.sort((a, b) => a.f - b.f);
    const centroid = Array.from({ length: dim }, (_, j) => simplex.slice(0, dim).reduce((s, v) => s + v.x[j], 0) / dim);
    const worst = simplex[dim];
    const at = (t: number) => centroid.map((c, j) => c + t * (worst.x[j] - c));
    const r = { x: at(-1), f: 0 };
    r.f = fx(r.x);
    if (r.f < simplex[0].f) {
      const e = { x: at(-2), f: 0 };
      e.f = fx(e.x);
      simplex[dim] = e.f < r.f ? e : r;
    } else if (r.f < simplex[dim - 1].f) {
      simplex[dim] = r;
    } else {
      const k = { x: at(0.5), f: 0 };
      k.f = fx(k.x);
      if (k.f < worst.f) simplex[dim] = k;
      else simplex = simplex.map((v, i) => (i === 0 ? v : { x: v.x.map((xj, j) => simplex[0].x[j] + 0.5 * (xj - simplex[0].x[j])), f: 0 })).map((v, i) => (i === 0 ? v : { x: v.x, f: fx(v.x) }));
    }
  }
  simplex.sort((a, b) => a.f - b.f);
  return { gamma: simplex[0].x.slice(0, p), beta: simplex[0].x.slice(p), f: simplex[0].f };
}

export function runQaoa(input: QaoaInput): QaoaResult {
  const n = input.assets.length;
  if (n < 2 || n > 14) throw new Error('QAOA simulation supports 2–14 assets');
  if (input.budget < 1 || input.budget > n) throw new Error('budget must be between 1 and the number of assets');
  const p = Math.min(Math.max(input.layers ?? 2, 1), 4);
  const cost = buildCost(input);
  const { gamma, beta, f } = optimiseAngles(cost, n, p);
  const { re, im } = simulate(cost, n, gamma, beta);

  const pick = (z: number) => input.assets.filter((_, i) => (z >> i) & 1).map((a) => a.symbol);
  const states = Array.from(cost, (c, z) => ({ z, c, p: re[z] ** 2 + im[z] ** 2 })).sort((a, b) => b.p - a.p);
  const feasible = states.filter((s) => pick(s.z).length === input.budget);
  const chosen = feasible[0] ?? states[0];

  let opt = 0;
  for (let z = 1; z < cost.length; z++) if (cost[z] < cost[opt]) opt = z;
  const worst = Math.max(...cost);

  const sel = pick(chosen.z);
  const selAssets = input.assets.filter((a) => sel.includes(a.symbol));
  const score = selAssets.map((a) => Math.max(a.expectedReturn, 0) / Math.max(a.volatility, 1e-6));
  const total = score.reduce((s, v) => s + v, 0);
  const weights = Object.fromEntries(selAssets.map((a, i) => [a.symbol, +(total > 0 ? score[i] / total : 1 / selAssets.length).toFixed(4)]));

  return {
    method: 'QAOA (statevector simulation)',
    qubits: n,
    layers: p,
    angles: { gamma: gamma.map((g) => +g.toFixed(4)), beta: beta.map((b) => +b.toFixed(4)) },
    expectedCost: +f.toFixed(6),
    selection: sel,
    weights,
    selectionCost: +chosen.c.toFixed(6),
    probabilityOfSelection: +chosen.p.toFixed(4),
    classicalOptimum: { selection: pick(opt), cost: +cost[opt].toFixed(6) },
    approximationRatio: +((worst - chosen.c) / Math.max(worst - cost[opt], 1e-12)).toFixed(4),
    matchesClassicalOptimum: chosen.z === opt,
    topStates: states.slice(0, 5).map((s) => ({ selection: pick(s.z), probability: +s.p.toFixed(4), cost: +s.c.toFixed(6) })),
    note: 'Exact classical simulation of the QAOA circuit. No quantum speed-up is claimed; the classical optimum is reported alongside for comparison.',
  };
}

export interface Slice {
  atMinute: number;
  amount: number;
}

/** Entropy: ANU quantum RNG when reachable, otherwise the OS CSPRNG. */
/**
 * Uniform [0,1) samples from ANU's quantum RNG, falling back to the OS CSPRNG.
 * With apiKey the key is sent as x-api-key (ANU's current API, api.quantumnumbers.anu.edu.au);
 * without it the legacy, rate-limited endpoint is used.
 */
export async function entropy(count: number, url?: string, f: typeof fetch = fetch, apiKey?: string): Promise<{ source: string; values: number[] }> {
  if (url) {
    try {
      const r = await f(`${url}?length=${count}&type=uint16`, { signal: AbortSignal.timeout(5000), headers: apiKey ? { 'x-api-key': apiKey } : undefined });
      if (r.ok) {
        const j = (await r.json()) as { success?: boolean; data?: number[] };
        if (j.success && Array.isArray(j.data) && j.data.length === count) return { source: 'ANU QRNG (quantum vacuum fluctuations)', values: j.data.map((v) => v / 65536) };
      }
    } catch {
      /* fall through */
    }
  }
  const b = randomBytes(count * 2);
  return { source: 'OS CSPRNG (QRNG unreachable)', values: Array.from({ length: count }, (_, i) => b.readUInt16BE(i * 2) / 65536) };
}

/**
 * Randomised TWAP: split an order into `chunks` pieces of random size at random
 * times inside the window, so the execution pattern cannot be predicted or copied.
 */
export function sliceOrder(total: number, chunks: number, windowMinutes: number, rnd: number[]): Slice[] {
  if (chunks < 1 || rnd.length < 2 * chunks) throw new Error('not enough entropy');
  const sizes = rnd.slice(0, chunks).map((u) => -Math.log(1 - u * 0.999)); // exponential → Dirichlet(1)
  const sum = sizes.reduce((s, v) => s + v, 0);
  const times = rnd.slice(chunks, 2 * chunks).map((u) => Math.round(u * windowMinutes)).sort((a, b) => a - b);
  let left = total;
  return sizes.map((s, i) => {
    const amt = i === chunks - 1 ? left : +((s / sum) * total).toFixed(6);
    left = +(left - amt).toFixed(6);
    return { atMinute: times[i], amount: amt };
  });
}
