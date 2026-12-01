// Exact order-statistic Beta quantiles and log-spaced QQ rank selection
// shared by `src/lib/pheweb/series-scan.ts`.

const LOG_SQRT_TWO_PI = 0.9189385332046727;
const BETA_EPSILON = 3e-14;
const BETA_MINIMUM = 1e-300;
const BETA_CONTINUED_FRACTION_MAX_ITERATIONS = 100_000;
// At the iteration cap, a + 2 * step + 1 is at most total + 2 * step
// because b >= 1. That 200,000 offset dominates every other integer addition:
// total + step, total + 2, the <= 62 small-shape recurrence offset, and the
// <= 14 combined log-beta shape shifts. Reserving it keeps every such index
// and order-statistic total exact before floating-point beta arithmetic starts.
const BETA_MAX_INTEGER_ADDITION = 2 * BETA_CONTINUED_FRACTION_MAX_ITERATIONS;
const BETA_MAX_SUPPORTED_SHAPE_TOTAL = Number.MAX_SAFE_INTEGER - BETA_MAX_INTEGER_ADDITION;

function assertOrderStatisticShapes(a, b) {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < 1) {
    throw new RangeError("beta shape parameters must be positive safe integers");
  }
  // Subtract before adding so an unsupported a + b is never formed even
  // transiently. All operands and the possible negative difference are safe.
  if (a > BETA_MAX_SUPPORTED_SHAPE_TOTAL - b) {
    throw new RangeError("beta shape total exceeds the supported safe integer bound");
  }
  return a + b;
}

function finalizeBetaProbability(value) {
  if (!Number.isFinite(value)) throw new RangeError("regularized beta did not produce a finite probability");
  const roundingAllowance = 64 * Number.EPSILON;
  if (value < -roundingAllowance || value > 1 + roundingAllowance) throw new RangeError("regularized beta produced an out-of-range probability");
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function stirlingCorrection(value) {
  const inverse = 1 / value;
  const squared = inverse * inverse;
  return inverse * (1 / 12 + squared * (-1 / 360 + squared * (1 / 1260 + squared * (-1 / 1680 + squared / 1188))));
}

function logBeta(a, b) {
  let shiftedA = a;
  let shiftedB = b;
  let adjustment = 0;
  while (shiftedA < 8) {
    adjustment += Math.log1p(shiftedB / shiftedA);
    shiftedA += 1;
  }
  while (shiftedB < 8) {
    adjustment += Math.log1p(shiftedA / shiftedB);
    shiftedB += 1;
  }
  const total = shiftedA + shiftedB;
  const logRatioA = shiftedA <= shiftedB
    ? Math.log(shiftedA / total)
    : Math.log1p(-shiftedB / total);
  const logRatioB = shiftedA <= shiftedB
    ? Math.log1p(-shiftedA / total)
    : Math.log(shiftedB / total);
  return (shiftedA - 0.5) * logRatioA
    + (shiftedB - 0.5) * logRatioB
    - 0.5 * Math.log(total)
    + LOG_SQRT_TWO_PI
    + stirlingCorrection(shiftedA) + stirlingCorrection(shiftedB) - stirlingCorrection(total)
    + adjustment;
}

function betaContinuedFraction(a, b, x) {
  let c = 1;
  let d = 1 - (a + b) * x / (a + 1);
  if (Math.abs(d) < BETA_MINIMUM) d = BETA_MINIMUM;
  d = 1 / d;
  let h = d;
  const maximumIterations = Math.max(200, Math.min(BETA_CONTINUED_FRACTION_MAX_ITERATIONS, Math.ceil(8 * Math.sqrt(a + b) + 200)));
  for (let step = 1; step <= maximumIterations; step += 1) {
    const twiceStep = 2 * step;
    let aa = step * (b - step) * x / ((a + twiceStep - 1) * (a + twiceStep));
    d = 1 + aa * d;
    if (Math.abs(d) < BETA_MINIMUM) d = BETA_MINIMUM;
    c = 1 + aa / c;
    if (Math.abs(c) < BETA_MINIMUM) c = BETA_MINIMUM;
    d = 1 / d;
    h *= d * c;
    aa = -(a + step) * (a + b + step) * x / ((a + twiceStep) * (a + twiceStep + 1));
    d = 1 + aa * d;
    if (Math.abs(d) < BETA_MINIMUM) d = BETA_MINIMUM;
    c = 1 + aa / c;
    if (Math.abs(c) < BETA_MINIMUM) c = BETA_MINIMUM;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) <= BETA_EPSILON) return h;
  }
  throw new RangeError("regularized beta continued fraction did not converge");
}

function isSmallIntegerShape(value) {
  return Number.isSafeInteger(value) && value >= 2 && value <= 64;
}

function addLogTerms(left, right) {
  const maximum = Math.max(left, right);
  return maximum + Math.log1p(Math.exp(Math.min(left, right) - maximum));
}

function cdfForIntegerFirstShape(x, a, b) {
  let logTerm = 0;
  let logSum = 0;
  for (let index = 1; index < a; index += 1) {
    logTerm += Math.log(b + index - 1) + Math.log(x) - Math.log(index);
    logSum = addLogTerms(logSum, logTerm);
  }
  const logSurvival = b * Math.log1p(-x) + logSum;
  return -Math.expm1(logSurvival);
}

function cdfForIntegerSecondShape(x, a, b) {
  let logTerm = 0;
  let logSum = 0;
  for (let index = 1; index < b; index += 1) {
    logTerm += Math.log(a + index - 1) + Math.log1p(-x) - Math.log(index);
    logSum = addLogTerms(logSum, logTerm);
  }
  return Math.exp(a * Math.log(x) + logSum);
}

function regularizedBeta(x, a, b) {
  if (!Number.isFinite(x) || x < 0 || x > 1) throw new RangeError("x must be a finite probability");
  const total = assertOrderStatisticShapes(a, b);
  if (x === 0 || x === 1) return finalizeBetaProbability(x);
  if (a === 1) return finalizeBetaProbability(-Math.expm1(b * Math.log1p(-x)));
  if (b === 1) return finalizeBetaProbability(Math.exp(a * Math.log(x)));
  if (isSmallIntegerShape(a)) return finalizeBetaProbability(cdfForIntegerFirstShape(x, a, b));
  if (isSmallIntegerShape(b)) return finalizeBetaProbability(cdfForIntegerSecondShape(x, a, b));
  if (a > b && x > 0.5) return finalizeBetaProbability(1 - regularizedBeta(1 - x, b, a));
  if (x === 0.5 && a === b) return finalizeBetaProbability(0.5);
  const logFront = -logBeta(a, b) + a * Math.log(x) + b * Math.log1p(-x);
  const front = Math.exp(logFront);
  const result = x < (a + 1) / (total + 2)
    ? front * betaContinuedFraction(a, b, x) / a
    : -Math.expm1(Math.log(front * betaContinuedFraction(b, a, 1 - x) / b));
  return finalizeBetaProbability(result);
}

export function inverseRegularizedBeta(q, a, b) {
  if (!Number.isFinite(q) || q < 0 || q > 1) throw new RangeError("q must be a finite probability");
  assertOrderStatisticShapes(a, b);
  if (q === 0 || q === 1) return finalizeBetaProbability(q);
  if (a === 1) return finalizeBetaProbability(-Math.expm1(Math.log1p(-q) / b));
  if (b === 1) return finalizeBetaProbability(Math.exp(Math.log(q) / a));
  if (a > b && q < 0.5) return finalizeBetaProbability(1 - inverseRegularizedBeta(1 - q, b, a));
  if (q > 0.5 && a >= b) return finalizeBetaProbability(1 - inverseRegularizedBeta(1 - q, b, a));
  let lower = 0;
  let upper = 1;
  for (let iteration = 0; iteration < 256; iteration += 1) {
    const middle = (lower + upper) / 2;
    const value = regularizedBeta(middle, a, b);
    if (value === q) return finalizeBetaProbability(middle);
    if (value < q) lower = middle;
    else upper = middle;
    if (upper - lower <= BETA_EPSILON * Math.max(Number.MIN_VALUE, Math.abs(lower), Math.abs(upper))) {
      const result = (lower + upper) / 2;
      return finalizeBetaProbability(result);
    }
  }
  throw new RangeError("inverse regularized beta did not converge");
}

export function selectQqRanks(count, maxPoints) {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("count must be a non-negative safe integer");
  if (!Number.isSafeInteger(maxPoints) || maxPoints < 2) throw new RangeError("maxPoints must be a safe integer >= 2");
  if (count <= maxPoints) return Array.from({ length: count }, (_, index) => index + 1);
  const ranks = new Set([1, count]);
  const denominator = maxPoints - 1;
  for (let index = 0; index < maxPoints; index += 1) {
    ranks.add(Math.max(1, Math.min(count, Math.round(Math.exp(index * Math.log(count) / denominator)))));
  }
  return [...ranks].sort((left, right) => left - right);
}
