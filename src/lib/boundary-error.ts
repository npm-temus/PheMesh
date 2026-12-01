/**
 * What an error boundary shows for the value it caught. `error` is `unknown`
 * per Next 16: Server Component errors arrive as `Error` instances (a generic
 * message plus `digest` in production), Client Component throws as-is.
 */
export function describeBoundaryError(error: unknown): {
  message: string;
  digest: string | null;
} {
  return {
    message:
      error instanceof Error && error.message
        ? error.message
        : "An unexpected error occurred while loading this page.",
    digest:
      error instanceof Error && "digest" in error && typeof error.digest === "string"
        ? error.digest
        : null,
  };
}
