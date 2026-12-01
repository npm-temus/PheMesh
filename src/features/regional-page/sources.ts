/**
 * The name of the annotation provider, in a module the browser can import. The server
 * stamps it on each layer it returns (`server.ts`) and an exported image prints it; the
 * file that fetches the layers (`portal.ts`) is `server-only`, so the client cannot read
 * it from there.
 */
export const PORTAL_SOURCE_LABEL = "LocusZoom portal (University of Michigan)";
