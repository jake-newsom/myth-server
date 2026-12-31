// Sandwich standard errors for the ability / stat coefficient ratio.
// Mirror games reuse the same deck treatments and seed. Group by treatment
// vector so the two residuals enter together. Include covariance with the
// stat conversion, which can dominate uncertainty for strong abilities.
export function abilityPrecision(
  rows: { f: Map<number, number>; y: number }[],
  w: Float64Array, jitter: number, penalty: number,
) {
  const n = w.length;
  const h = Array.from({ length: n }, (_, i) => {
    const row = new Float64Array(n * 2);
    row[i] = i < jitter ? penalty : 0;
    row[n + i] = 1;
    return row;
  });
  const groups = new Map<string, { f: Map<number, number>; residual: number }>();
  for (const { f, y } of rows) {
    let z = 0;
    for (const [i, x] of f) z += x * w[i];
    const p = 1 / (1 + Math.exp(-z));
    for (const [i, x] of f)
      for (const [j, v] of f) h[i][j] += p * (1 - p) * x * v;
    const key = JSON.stringify([...f]);
    const g = groups.get(key) ?? { f, residual: 0 };
    g.residual += y - p;
    groups.set(key, g);
  }
  // Invert the penalized Hessian. Unused positional features have zero
  // information and contribute nothing to the influence calculation.
  for (let i = 0; i < n; i++) {
    const pivot = h[i][i];
    if (pivot < 1e-10) continue;
    for (let k = i; k < 2 * n; k++) h[i][k] /= pivot;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const a = h[j][i];
      for (let k = i; k < 2 * n; k++) h[j][k] -= a * h[i][k];
    }
  }
  const variance = new Float64Array(jitter);
  let statVariance = 0;
  for (const { f, residual } of groups.values()) {
    const shift = (i: number) => {
      let value = 0;
      for (const [k, x] of f) value += h[i][n + k] * x;
      return value * residual;
    };
    const stat = shift(jitter);
    statVariance += stat ** 2;
    for (let i = 0; i < jitter; i++)
      variance[i] += ((shift(i) - w[i] / w[jitter] * stat) / w[jitter]) ** 2;
  }
  return { se: (i: number) => Math.sqrt(variance[i]), statSE: Math.sqrt(statVariance), groups: groups.size };
}
