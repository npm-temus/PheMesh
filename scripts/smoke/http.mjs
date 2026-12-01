// The smoke runner's one HTTP helper, shared by the per-feature verifiers.

export function visibleMarkup(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
}

export async function request(server, pathname) {
  const response = await fetch(`${server.origin}${pathname}`, {
    redirect: "manual", signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  return { response, text, markup: visibleMarkup(text) };
}
