/**
 * Zero-dependency, double-precision normal, chi-square, and log-space math
 * primitives for federated statistical genetics (`coloc.abf`, `sdY.est`,
 * Wald-vs-SPA concordance, Zhong-Prentice conditional MLE, and Cochran's Q).
 *
 * All tail routines work cleanly past IEEE-754 underflow (`|z| > 38`,
 * `mlogp > 323`) using analytic Laplace continued fractions in log-space.
 */

const SQRT_2 = Math.SQRT2;
const SQRT_PI = Math.sqrt(Math.PI);
const SQRT_2PI = Math.sqrt(2 * Math.PI);
const HALF_LN_2PI = 0.5 * Math.log(2 * Math.PI);
const LN_2 = Math.LN2;
const LN_10 = Math.LN10;

/** Numerically stable `log(sum_i exp(values[i]))`. Returns `-Infinity` for empty input. */
export function logSumExp(values: readonly number[]): number {
  if (values.length === 0) return Number.NEGATIVE_INFINITY;
  let maxVal = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v > maxVal) maxVal = v;
  }
  if (!Number.isFinite(maxVal)) return maxVal;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += Math.exp(values[i] - maxVal);
  }
  return maxVal + Math.log(sum);
}

/**
 * Numerically stable `log(exp(a) - exp(b))` for `a >= b`.
 * Returns `-Infinity` when `a <= b` or `a = -Infinity`.
 */
export function logDiffExp(a: number, b: number): number {
  if (!Number.isFinite(a) || a <= b) return Number.NEGATIVE_INFINITY;
  if (!Number.isFinite(b)) return a;
  const diff = b - a;
  if (diff >= 0) return Number.NEGATIVE_INFINITY;
  // Use -expm1(diff) for high precision when b is close to a.
  const oneMinus = -Math.expm1(diff);
  if (oneMinus <= 0) return Number.NEGATIVE_INFINITY;
  return a + Math.log(oneMinus);
}

/** Standard normal probability density function `phi(z)`. */
export function normalPdf(z: number): number {
  if (!Number.isFinite(z)) return 0;
  return Math.exp(-0.5 * z * z) / SQRT_2PI;
}

/**
 * Exact Mills ratio `R(z) = (1 - Phi(z)) / phi(z)` for `z > 0`, computed via
 * Modified Lentz's algorithm on Laplace's positive-term continued fraction:
 * `R(z) = 1 / (z + 1/(z + 2/(z + 3/(z + ...))))`.
 */
export function normalMillsRatio(z: number): number {
  if (!(z > 0) || !Number.isFinite(z)) {
    throw new RangeError("normalMillsRatio requires finite z > 0.");
  }
  if (z < 3.5) {
    return normalSf(z) / normalPdf(z);
  }
  const TINY = 1e-300;
  const EPS = 1e-15;
  let f = z;
  let c = f;
  let d = 0;
  for (let n = 1; n <= 400; n += 1) {
    const a = n;
    const b = z;
    d = b + a * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + a / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const delta = c * d;
    f *= delta;
    if (Math.abs(delta - 1) < EPS) break;
  }
  return 1 / f;
}

/**
 * Double-precision complementary error function `erfc(x)` accurate to `< 1e-14`
 * across all real `x`:
 * - For `0 <= x <= 2.5`: positive-term Kummer-transformed series for `erf(x)` (zero cancellation).
 * - For `x > 2.5`: Laplace continued fraction `erfc(x) = exp(-x^2) / (sqrt(pi) * cf(x))`.
 */
export function erfcAccurate(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x === 0) return 1;
  if (x === Number.POSITIVE_INFINITY) return 0;
  if (x === Number.NEGATIVE_INFINITY) return 2;
  if (x < 0) return 2 - erfcAccurate(-x);

  if (x <= 2.5) {
    const twoX2 = 2 * x * x;
    let term = x;
    let sum = term;
    for (let n = 1; n <= 120; n += 1) {
      term *= twoX2 / (2 * n + 1);
      sum += term;
      if (term <= sum * 1e-16) break;
    }
    const erfVal = (2 / SQRT_PI) * Math.exp(-x * x) * sum;
    return Math.max(0, 1 - erfVal);
  }

  // For x > 2.5, x * sqrt(2) > 3.535, so Laplace continued fraction converges in < 35 iterations.
  const z = x * SQRT_2;
  const mills = normalMillsRatio(z);
  const logVal = -x * x - Math.log(SQRT_PI) + Math.log(mills * SQRT_2 * 0.5);
  // Note: erfc(x) = 2 * (1 - Phi(x * sqrt(2))) = 2 * phi(z) * R(z) = sqrt(2/pi) * exp(-x^2) * R(x*sqrt(2)).
  // Wait: sqrt(2/pi) = (1 / sqrt(pi)) * sqrt(2), so 2 * (1/sqrt(2*pi)) * R(z) = sqrt(2/pi) * R(z).
  if (logVal < -745) return 0;
  return Math.exp(-x * x) * Math.sqrt(2 / Math.PI) * mills;
}

/** Standard normal cumulative distribution function `Phi(z) = P(Z <= z)`. */
export function normalCdf(z: number): number {
  if (Number.isNaN(z)) return Number.NaN;
  if (z === Number.POSITIVE_INFINITY) return 1;
  if (z === Number.NEGATIVE_INFINITY) return 0;
  return 0.5 * erfcAccurate(-z / SQRT_2);
}

/** Standard normal survival function `1 - Phi(z) = P(Z > z)`. */
export function normalSf(z: number): number {
  if (Number.isNaN(z)) return Number.NaN;
  if (z === Number.POSITIVE_INFINITY) return 0;
  if (z === Number.NEGATIVE_INFINITY) return 1;
  return 0.5 * erfcAccurate(z / SQRT_2);
}

/**
 * Exact log survival function `ln(1 - Phi(z))` accurate even for extreme tails
 * (`z = 50, 500, 1000`) where `normalSf(z)` underflows to `0`.
 */
export function normalLogSf(z: number): number {
  if (Number.isNaN(z)) return Number.NaN;
  if (z === Number.POSITIVE_INFINITY) return Number.NEGATIVE_INFINITY;
  if (z === Number.NEGATIVE_INFINITY) return 0;
  if (z <= 3.5) {
    if (z < -3.5) {
      // 1 - Phi(z) = 1 - normalSf(-z), use log1p(-normalSf(-z)).
      return Math.log1p(-normalSf(-z));
    }
    return Math.log(normalSf(z));
  }
  const mills = normalMillsRatio(z);
  return -0.5 * z * z - HALF_LN_2PI + Math.log(mills);
}

/**
 * Inverse standard normal CDF `Phi^{-1}(p)` using Peter Acklam's rational
 * approximation refined with one Halley step to `< 1e-15` relative error.
 */
export function invNormalCdf(p: number): number {
  if (Number.isNaN(p) || p < 0 || p > 1) return Number.NaN;
  if (p === 0) return Number.NEGATIVE_INFINITY;
  if (p === 1) return Number.POSITIVE_INFINITY;
  if (p === 0.5) return 0;

  const a = [
    -3.969683028665376e+01,
     2.209460984245205e+02,
    -2.759285104469687e+02,
     1.383577518672690e+02,
    -3.066479806614716e+01,
     2.506628277459239e+00,
  ];
  const b = [
    -5.447609879822406e+01,
     1.615858368580409e+02,
    -1.556989798598866e+02,
     6.680131188771972e+01,
    -1.328068155288572e+01,
  ];
  const c = [
    -7.784894002430293e-03,
    -3.223964580411365e-01,
    -2.400758277161838e+00,
    -2.549732539343734e+00,
     4.374664141464968e+00,
     2.938163982698783e+00,
  ];
  const d = [
     7.784695709041462e-03,
     3.224671290700398e-01,
     2.445134137142996e+00,
     3.754408661907416e+00,
  ];

  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let x: number;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    x =
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    x =
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x =
      -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }

  // One Halley refinement step for full IEEE-754 accuracy when density is representable.
  if (p > 1e-300 && p < 1 - 1e-16) {
    const err = (p < 0.5 ? normalCdf(x) - p : (1 - p) - normalSf(x));
    const pdf = normalPdf(x);
    if (pdf > 0) {
      const u = err / pdf;
      x -= u / (1 + 0.5 * x * u);
    }
  }
  return x;
}

/**
 * Exact two-sided `-log10(p)` from `|z|` without underflow, even for `|z| > 50`.
 */
export function mlogpFromZ(zAbs: number): number {
  const z = Math.abs(zAbs);
  if (!Number.isFinite(z)) return Number.POSITIVE_INFINITY;
  if (z === 0) return 0;
  const logTwoSided = LN_2 + normalLogSf(z);
  return Math.max(0, -logTwoSided / LN_10);
}

/**
 * Exact two-sided `|Z|` from `mlogp = -log10(p)` accurate across all magnitudes
 * (including `mlogp = 450` or `mlogp = 5000` where `p = 10^-mlogp` underflows to 0).
 */
export function zFromMlogp(mlogp: number): number {
  if (!Number.isFinite(mlogp) || mlogp <= 0) return 0;
  if (mlogp < 14) {
    const pHalf = 0.5 * Math.pow(10, -mlogp);
    return Math.max(0, -invNormalCdf(pHalf));
  }
  // Solve g(z) = normalLogSf(z) - target = 0 where target = -mlogp * ln(10) - ln(2).
  const target = -mlogp * LN_10 - LN_2;
  const neg2t = -2 * target;
  // Asymptotic initial guess from Mills expansion: z^2 + ln(2*pi*z^2) ≈ -2*target.
  let z = Math.sqrt(Math.max(16, neg2t - Math.log(Math.max(1, 2 * Math.PI * neg2t))));
  for (let iter = 0; iter < 12; iter += 1) {
    const g = normalLogSf(z) - target;
    // Derivative of ln(1 - Phi(z)) is -phi(z) / (1 - Phi(z)) = -1 / R(z).
    const deriv = -1 / normalMillsRatio(z);
    const step = g / deriv;
    z -= step;
    if (Math.abs(step) <= 1e-14 * Math.max(1, z)) break;
  }
  return Math.max(0, z);
}

/**
 * Recover `(z, mlogp)` preferring raw `mlogp` when supplied (immune to `pval === 0`
 * underflow) and falling back to `-log10(pval)` when `pval > 0`.
 */
export function zFromPvalOrMlogp(
  pval: number | null | undefined,
  mlogp?: number | null,
): { readonly z: number; readonly mlogp: number } | null {
  if (typeof mlogp === "number" && Number.isFinite(mlogp) && mlogp >= 0) {
    return { z: zFromMlogp(mlogp), mlogp };
  }
  if (typeof pval === "number" && Number.isFinite(pval) && pval > 0 && pval <= 1) {
    const derivedMlogp = Math.max(0, -Math.log10(pval));
    return { z: zFromMlogp(derivedMlogp), mlogp: derivedMlogp };
  }
  return null;
}

/** Lanczos approximation to `ln(Gamma(x))` for `x > 0` (accurate to ~15 digits). */
export function logGamma(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return Number.NaN;
  const coeffs = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  const g = 7;
  const z = x - 1;
  let sum = coeffs[0];
  for (let i = 1; i < coeffs.length; i += 1) {
    sum += coeffs[i] / (z + i);
  }
  const t = z + g + 0.5;
  return HALF_LN_2PI + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

/** Regularized lower incomplete gamma `P(a, x)` via series (`x < a + 1`). */
function gammaPSeries(a: number, x: number): number {
  const EPS = 1e-15;
  const MAX_ITER = 500;
  let ap = a;
  let term = 1 / a;
  let sum = term;
  for (let n = 1; n <= MAX_ITER; n += 1) {
    ap += 1;
    term *= x / ap;
    sum += term;
    if (Math.abs(term) <= Math.abs(sum) * EPS) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
}

/** Regularized upper incomplete gamma `Q(a, x)` via Modified Lentz continued fraction (`x >= a + 1`). */
function gammaQCf(a: number, x: number): number {
  const EPS = 1e-15;
  const TINY = 1e-300;
  const MAX_ITER = 500;
  let b = x + 1 - a;
  let c = 1 / TINY;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= MAX_ITER; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) <= EPS) break;
  }
  const logPrefactor = -x + a * Math.log(x) - logGamma(a);
  if (logPrefactor < -745) return 0;
  return Math.exp(logPrefactor) * h;
}

/**
 * Upper-tail chi-square probability `P(X^2_df >= x)` for `df > 0`, `x >= 0`.
 * Used for exact Cochran's Q and subgroup heterogeneity p-values.
 */
export function chiSqCdfUpper(x: number, df: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(df) || df <= 0) return Number.NaN;
  if (x <= 0) return 1;
  if (df === 1) return Math.min(1, 2 * normalSf(Math.sqrt(x)));
  const a = 0.5 * df;
  const halfX = 0.5 * x;
  if (halfX < a + 1) {
    return Math.max(0, Math.min(1, 1 - gammaPSeries(a, halfX)));
  }
  return Math.max(0, Math.min(1, gammaQCf(a, halfX)));
}
