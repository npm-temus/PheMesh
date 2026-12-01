// Inverse standard normal CDF (Acklam's rational approximation; |relative error| < 1.15e-9
// over (0, 1)) and the genomic inflation factor built on it.
//
// The upper tail (p > 0.97575) retains `Math.log1p(-probability)` for numerical
// reproducibility across builds. Returns NaN outside (0, 1).

function inverseNormal(probability) {
  if (!(probability > 0 && probability < 1)) return Number.NaN;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (probability < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(probability));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (probability <= 0.97575) {
    const q = probability - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log1p(-probability));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

function computedLambda(median) {
  if (median === 0) return null;
  if (median === 1) return 0;
  if (!(median > 0 && median < 1)) return null;
  const z = inverseNormal(1 - median / 2);
  const lambda = z * z / 0.4549364;
  return Number.isFinite(lambda) ? lambda : null;
}

export { computedLambda, inverseNormal };
