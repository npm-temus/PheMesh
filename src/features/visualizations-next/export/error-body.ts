/** Reads a failed export response's JSON error body without trusting it. */

export type ParsedExportErrorBody = Readonly<{
  code: string | null;
  message: string | null;
}>;

const MAX_SAFE_ERROR_MESSAGE_LENGTH = 240;
const MAX_ERROR_BODY_PARSE_LENGTH = 16_384;

function cleanServerMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (!normalized || normalized.length > MAX_SAFE_ERROR_MESSAGE_LENGTH) return null;
  if (/[<>]/u.test(normalized)) return null;
  return normalized.replace(/\.+$/u, "") || null;
}

function cleanErrorCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return /^[a-z0-9_ -]{1,80}$/iu.test(normalized) ? normalized.toLowerCase() : null;
}

function extractParsedError(parsed: unknown): ParsedExportErrorBody {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { code: null, message: null };
  }
  const record = parsed as Record<string, unknown>;
  const code = cleanErrorCode(record.code) ?? cleanErrorCode(record.error);
  const message = cleanServerMessage(record.message);
  return { code, message };
}

export async function parseExportErrorBody(response: Response): Promise<ParsedExportErrorBody> {
  try {
    const contentType = response.headers?.get?.("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/html") || contentType.includes("application/octet-stream")) {
      return { code: null, message: null };
    }
    if (typeof response.text === "function") {
      const text = await response.text();
      const trimmed = text.trim();
      if (!trimmed || trimmed.length > MAX_ERROR_BODY_PARSE_LENGTH || !trimmed.startsWith("{")) {
        return { code: null, message: null };
      }
      return extractParsedError(JSON.parse(trimmed));
    }
    if (typeof response.json === "function") {
      return extractParsedError(await response.json());
    }
  } catch {
    // Ignore malformed or unreadable error bodies and fall back to status copy.
  }
  return { code: null, message: null };
}
