/**
 * PheWeb2's strongest-association plotting algorithm, translated from
 * GaglianoTaliun-Lab/PheWeb2-API/pheweb_api/models/utils.py (MIT).
 * Copyright (c) 2025 Gagliano and Taliun Labs. See THIRD_PARTY_NOTICES.md.
 * Keep this separate from the full-series, source-AF plots used by our UI.
 */
export interface Pheweb2PlotRow extends Record<string, unknown> {
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  pval: number;
}

class StrongestRows {
  private rows: Pheweb2PlotRow[] = [];

  /** Python heapq descends first, choosing the right child on priority ties. */
  private replaceRoot(rows: Pheweb2PlotRow[], row: Pheweb2PlotRow): void {
    let index = 0;
    while (2 * index + 1 < rows.length) {
      let child = 2 * index + 1;
      if (child + 1 < rows.length && rows[child].pval <= rows[child + 1].pval) child += 1;
      rows[index] = rows[child];
      index = child;
    }
    // The replacement may belong above that leaf. Equal priorities must stay
    // where heapq put them: they affect which variant is evicted next.
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (row.pval <= rows[parent].pval) break;
      rows[index] = rows[parent];
      index = parent;
    }
    rows[index] = row;
  }

  add(row: Pheweb2PlotRow, overflow: (row: Pheweb2PlotRow) => void) {
    const rows = this.rows;
    if (rows.length < 500) {
      let i = rows.length;
      rows.push(row);
      while (i > 0) {
        const parent = (i - 1) >>> 1;
        if (rows[parent].pval >= row.pval) break;
        rows[i] = rows[parent];
        i = parent;
      }
      rows[i] = row;
      return;
    }
    if (row.pval >= rows[0].pval) return overflow(row);
    const evicted = rows[0];
    this.replaceRoot(rows, row);
    overflow(evicted);
  }

  values() {
    const rows = this.rows.slice();
    const values: Pheweb2PlotRow[] = [];
    while (rows.length) {
      const last = rows.pop()!;
      if (!rows.length) values.push(last);
      else {
        values.push(rows[0]);
        this.replaceRoot(rows, last);
      }
    }
    return values;
  }
}

const CHROMS = [...Array.from({ length: 22 }, (_, i) => String(i + 1)), "X", "Y", "MT"];
const BIN_BP = 3_000_000;

type DoubleDouble = readonly [number, number];
const sum = (a: number, b: number): DoubleDouble => {
  const high = a + b, middle = high - a;
  return [high, (a - (high - middle)) + (b - middle)];
};
const add = (a: DoubleDouble, b: DoubleDouble): DoubleDouble => {
  const [high, low] = sum(a[0], b[0]);
  return sum(high, low + a[1] + b[1]);
};
const multiply = (a: DoubleDouble, b: DoubleDouble): DoubleDouble => {
  const product = a[0] * b[0];
  const splitA = 134_217_729 * a[0], splitB = 134_217_729 * b[0];
  const highA = splitA - (splitA - a[0]), highB = splitB - (splitB - b[0]);
  const lowA = a[0] - highA, lowB = b[0] - highB;
  const error = ((highA * highB - product) + highA * lowB + lowA * highB) + lowA * lowB;
  return sum(product, error + a[0] * b[1] + a[1] * b[0] + a[1] * b[1]);
};
const divide = (a: DoubleDouble, b: DoubleDouble): DoubleDouble => {
  const quotient = a[0] / b[0];
  const product = multiply(b, [quotient, 0]);
  const remainder = add(a, [-product[0], -product[1]]);
  return sum(quotient, (remainder[0] + remainder[1]) / b[0]);
};

/**
 * V8 and Python's libm can differ by one ULP at a q-bin edge. Recompute only
 * those values with compensated arithmetic instead of snapping across the
 * edge: distinct input doubles immediately either side must stay distinct.
 */
function negativeLog10(pval: number, width: number, corrections: Map<number, number>): number {
  const q = -Math.log10(pval), bin = q / width;
  if (Math.abs(bin - Math.round(bin)) > 8 * Number.EPSILON * Math.max(1, bin)) return q;
  const cached = corrections.get(pval);
  if (cached !== undefined) return cached;
  let exponent = Math.floor(Math.log2(pval));
  let mantissa = pval / 2 ** exponent;
  if (mantissa > Math.SQRT2) { mantissa /= 2; exponent += 1; }
  const z = divide([mantissa - 1, 0], sum(mantissa, 1));
  const square = multiply(z, z);
  let power = z, series = z;
  // |z| <= 0.172 after binary range reduction. The omitted tail is < 1e-36.
  for (let denominator = 3; denominator <= 47; denominator += 2) {
    power = multiply(power, square);
    series = add(series, divide(power, [denominator, 0]));
  }
  const ln2: DoubleDouble = [0.6931471805599453, 2.3190468138462996e-17];
  const ln10: DoubleDouble = [2.302585092994046, -2.1707562233822494e-16];
  const logarithm = add(multiply(series, [2, 0]), multiply(ln2, [exponent, 0]));
  const result = divide(logarithm, ln10);
  const corrected = -(result[0] + result[1]);
  // Source p-values often repeat. Keep the rare expensive corrections bounded.
  if (corrections.size >= 64) corrections.delete(corrections.keys().next().value!);
  corrections.set(pval, corrected);
  return corrected;
}

/** Incremental input preserves upstream ordering without retaining the whole filtered table. */
export function createPheweb2Binner() {
  const peaks = new StrongestRows(), points = new StrongestRows();
  const bins = new Map<string, { chrom: string; start: number; qvals: Set<number> }>();
  const logCorrections = new Map<number, number>();
  let width = 0.05;
  let best: Pheweb2PlotRow | null = null;
  let lastPos = 0;
  let significant = 0;
  let finished = false;
  const rounded = (q: number) => {
    // Match Python float floor division at representational boundaries (e.g. 0.5 // 0.05).
    const division = (q - q % width) / width;
    let quotient = Math.floor(division);
    if (division - quotient > 0.5) quotient += 1;
    return Math.round((quotient * width + width / 2) * 1000) / 1000;
  };
  const bin = (row: Pheweb2PlotRow) => {
    const start = Math.floor(row.pos / BIN_BP) * BIN_BP;
    const key = `${row.chrom}:${start}`;
    let value = bins.get(key);
    if (!value) bins.set(key, value = { chrom: row.chrom, start, qvals: new Set() });
    // JSON has no Infinity. Preserve p=0 on points and cap only its plotted ordinate.
    value.qvals.add(row.pval === 0 ? 323 : rounded(negativeLog10(row.pval, width, logCorrections)));
  };
  const point = (row: Pheweb2PlotRow) => points.add(row, bin);
  const closePeak = () => {
    if (best) peaks.add({ ...best, num_significant_in_peak: significant }, point);
  };
  const processVariant = (source: Pheweb2PlotRow) => {
    if (finished) throw new Error("The PheWeb2 binner has already finished.");
    const row = { ...source };
    if (row.pval === 0) {
      width = 0.2;
    } else {
      let q = -Math.log10(row.pval);
      if (Math.abs(q - 20) < 1e-12 || Math.abs(q - 40) < 1e-12)
        q = negativeLog10(row.pval, width, logCorrections);
      if (q > 40) width = 0.2;
      else if (q > 20 && width < 0.1) width = 0.1;
    }
    if (row.pval < 1e-6) {
      if (!best || best.chrom !== row.chrom || lastPos + 200_000 <= row.pos) {
        closePeak();
        best = row;
        significant = Number(row.pval < 5e-8);
      } else {
        significant += Number(row.pval < 5e-8);
        if (row.pval >= best.pval) point(row);
        else { point(best); best = row; }
      }
      lastPos = row.pos;
    } else point(row);
  };
  const getResult = () => {
    if (finished) throw new Error("The PheWeb2 binner has already finished.");
    finished = true;
    closePeak();
    const unbinned_variants = [...points.values(), ...peaks.values().map(row => ({ ...row, peak: true }))]
      .sort((a, b) => a.pval - b.pval);
    const variant_bins = [...bins.values()]
      .sort((a, b) => CHROMS.indexOf(a.chrom) - CHROMS.indexOf(b.chrom) || a.start - b.start)
      .map(value => {
        const q = [...value.qvals].map(qval => qval === 323 ? 323 : rounded(qval)).sort((a, b) => a - b);
        const extents: number[][] = [];
        for (const number of q) {
          const previous = extents.at(-1);
          if (previous && number <= previous[1] + width * 1.1) previous[1] = number;
          else extents.push([number, number]);
        }
        return {
          chrom: value.chrom,
          pos: value.start + BIN_BP / 2,
          qvals: extents.filter(([a, b]) => a === b).map(([a]) => a),
          qval_extents: extents.filter(([a, b]) => a !== b),
        };
      });
    return { variant_bins, unbinned_variants };
  };
  return { processVariant, getResult };
}

export function binPheweb2Rows(rows: readonly Pheweb2PlotRow[]) {
  const binner = createPheweb2Binner();
  for (const row of rows) binner.processVariant(row);
  return binner.getResult();
}
