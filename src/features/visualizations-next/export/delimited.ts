export type DelimitedCell = string | number | boolean | null;
export type DelimitedRow = Readonly<Record<string, DelimitedCell>>;

const encoder = new TextEncoder();
const FORMULA_START_CHAR = /^[=+\-@]$/u;
const WHITESPACE_CHAR = /^\s$/u;
const QUOTE_SPECIAL_RE = /["\r\n]/u;

/**
 * True when a string cell begins with a spreadsheet formula prefix (`=`, `+`,
 * `-`, `@`, `\t`, `\r`, `\n`), even after leading UTF-8 BOM (`\uFEFF`) or
 * whitespace characters.
 */
function hasFormulaPrefix(text: string): boolean {
  if (text.length === 0) return false;
  const first = text.charCodeAt(0);
  // Fast path: ordinary alphanumeric/punctuation starts cannot be whitespace, BOM, or formula prefixes.
  if (
    (first >= 48 && first <= 57) || // 0-9
    (first >= 65 && first <= 90) || // A-Z
    (first >= 97 && first <= 122) || // a-z
    first === 46 || // .
    first === 58 || // :
    first === 59 || // ;
    first === 95 // _
  ) {
    return false;
  }
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "\t" || ch === "\r" || ch === "\n") return true;
    if (ch === "\uFEFF" || WHITESPACE_CHAR.test(ch)) {
      index += 1;
      continue;
    }
    return FORMULA_START_CHAR.test(ch);
  }
  return false;
}

export function assertDelimitedColumns(columns: readonly string[]): void {
  if (columns.length === 0 || new Set(columns).size !== columns.length) {
    throw new TypeError("Delimited exports require unique fixed columns");
  }
  for (const column of columns) {
    if (!column.trim() || /[\u0000-\u001f\u007f]/u.test(column)) {
      throw new TypeError("Delimited column names must be non-empty safe text");
    }
  }
}

/**
 * One RFC-4180 cell: null is blank, numbers and booleans print as themselves,
 * and text is quoted when it holds the delimiter, a double quote, CR or LF.
 *
 * Spreadsheets evaluate a cell that opens with =, +, - or @ (even after
 * leading UTF-8 BOM or whitespace, or with a leading tab/CR/LF), so free
 * text carried by an export — gene_name, consequence, trait labels — could
 * execute on open. The guard is keyed on the cell being a STRING, never on
 * the rendered text: a numeric cell renders "-3" and must stay the number
 * -3, so a text-keyed guard would silently corrupt every negative beta into
 * a quoted label.
 */
export function quoteDelimitedCell(value: DelimitedCell, delimiter: "," | "\t"): string {
  if (value === null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Delimited exports require finite numeric cells");
    }
    return String(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (hasFormulaPrefix(value)) {
    return `"'${value.replaceAll('"', '""')}"`;
  }
  return value.includes(delimiter) || QUOTE_SPECIAL_RE.test(value)
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

/**
 * One CRLF-terminated record as text: the header row when `row` is null,
 * otherwise each column's cell from `prefix`, then the row's own key, then
 * blank.
 */
export function formatDelimitedRecord(
  columns: readonly string[],
  row: Readonly<object> | null,
  delimiter: "," | "\t",
  prefix: DelimitedRow = {},
): string {
  if (row === null) {
    let line = "";
    for (let index = 0; index < columns.length; index += 1) {
      if (index > 0) line += delimiter;
      line += quoteDelimitedCell(columns[index], delimiter);
    }
    return `${line}\r\n`;
  }
  const rowRecord = row as Readonly<Record<string, unknown>>;
  let line = "";
  for (let index = 0; index < columns.length; index += 1) {
    const column = columns[index];
    const value = (
      Object.hasOwn(prefix, column)
        ? prefix[column]
        : Object.hasOwn(rowRecord, column)
          ? rowRecord[column]
          : null
    ) ?? null;
    if (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new TypeError("Delimited export cells must be scalar values");
    }
    if (index > 0) line += delimiter;
    line += quoteDelimitedCell(value, delimiter);
  }
  return `${line}\r\n`;
}

/** `formatDelimitedRecord` as UTF-8 bytes, for exports that stream or Blob their records. */
export function encodeDelimitedRecord(
  columns: readonly string[],
  row: Readonly<object> | null,
  delimiter: "," | "\t",
  prefix: DelimitedRow = {},
): Uint8Array {
  return encoder.encode(formatDelimitedRecord(columns, row, delimiter, prefix));
}

/** Strip leading U+FEFF (BOM) characters so spreadsheet parsers cannot bypass the formula-injection guard. */
function stripLeadingBom(value: string): string {
  return value.replace(/^[\uFEFF ]+/u, (prefix) => prefix.replaceAll("\uFEFF", ""));
}

/** A copy of `record` whose string cells have their leading BOMs stripped (see `stripLeadingBom`). */
export function sanitizeDelimitedRecord(record: Record<string, DelimitedCell>): Record<string, DelimitedCell> {
  const sanitized: Record<string, DelimitedCell> = {};
  for (const [key, value] of Object.entries(record)) {
    sanitized[key] = typeof value === "string" ? stripLeadingBom(value) : value;
  }
  return sanitized;
}
