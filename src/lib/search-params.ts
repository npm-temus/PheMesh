/** Every value of a route's `searchParams` record, repeated keys included, in order. */
export function searchParamsFromRecord(record: Readonly<Record<string, string | string[] | undefined>>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, entry);
  }
  return params;
}

/** A query as `URLSearchParams`, whether it arrives as one or as a route's `searchParams` record. */
export function toSearchParams(input: Readonly<Record<string, string | string[] | undefined>> | URLSearchParams): URLSearchParams {
  return input instanceof URLSearchParams ? input : searchParamsFromRecord(input);
}
