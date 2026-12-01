/** Dynamic responses: never a shared cache. */
export const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store", Vary: "Cookie" } as const;

/** Dynamic responses the browser may keep but must revalidate; never a shared cache. */
export const PRIVATE_REVALIDATE = { "Cache-Control": "private, max-age=0, must-revalidate", Vary: "Cookie" } as const;
