import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { Pheweb2ApiError } from "@/lib/pheweb/pheweb2-api";
import { handlePheweb2ApiRequest } from "@/server/handlers/pheweb2-api";

type Dependencies = NonNullable<Parameters<typeof handlePheweb2ApiRequest>[1]>;

function dependencies() {
  return {
    load: vi.fn<NonNullable<Dependencies["load"]>>(async () => ({ status: 200, data: [{ pval: 1e-12 }] })),
    batch: vi.fn<NonNullable<Dependencies["batch"]>>(async () => ({ message: "success", data: {} })),
    download: vi.fn<NonNullable<Dependencies["download"]>>(async () => new Response("chrom\tpos\n1\t100\n", { headers: { Vary: "Accept-Encoding" } })),
    exportsEnabled: () => true,
  };
}
const request = (resource: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`https://example.test/api/v1${resource}`, init);
const isPrivate = (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("vary")).toContain("Cookie");
};

describe("versioned PheWeb2 HTTP boundary", () => {
  it("passes a decoded region identity and separate filter parameters exactly once", async () => {
    const deps = dependencies();
    const response = await handlePheweb2ApiRequest(request("/phenotypes/trait/.group/region/1%3A100-200"), deps);
    expect(response.status).toBe(200);
    expect(deps.load.mock.calls[0][0]).toEqual(["phenotypes", "trait", ".group", "region", "1:100-200"]);
    isPrivate(response);
    const encoded = await handlePheweb2ApiRequest(request("/gene/name%252Fother"), deps);
    expect(encoded.status).toBe(200);
    expect(deps.load.mock.calls[1][0]).toEqual(["gene", "name%2Fother"]);
  });

  it("rejects encoded path separators and malformed encoding before a data load", async () => {
    for (const resource of ["/gene/name%2Fother", "/gene/name%5Cother", "/gene/%", "/gene/name%00"]) {
      const deps = dependencies();
      const response = await handlePheweb2ApiRequest(request(resource), deps);
      expect(response.status).toBe(400);
      isPrivate(response);
      expect(deps.load).not.toHaveBeenCalled();
    }
  });

  it("rejects ignored or repeated filter arguments before loading a scientific result", async () => {
    for (const resource of ["/phenotypes/trait/group/manhattan?min_maf=0.1", "/phenotypes/trait/group/filter?min_maf=0.1&min_maf=0.2", "/autocomplete?query=HBB&dataset=other"]) {
      const deps = dependencies();
      const response = await handlePheweb2ApiRequest(request(resource), deps);
      expect(response.status).toBe(400);
      expect(deps.load).not.toHaveBeenCalled();
      isPrivate(response);
    }
  });

  it("makes HEAD bodyless and OPTIONS explicit without loading any data", async () => {
    const deps = dependencies();
    const head = await handlePheweb2ApiRequest(request("/phenotypes", { method: "HEAD" }), deps);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    isPrivate(head);
    deps.load.mockClear();
    const options = await handlePheweb2ApiRequest(request("/phenotypes/variants", { method: "OPTIONS" }), deps);
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toBe("POST, OPTIONS");
    expect(deps.load).not.toHaveBeenCalled();
    isPrivate(options);
  });

  it("gates downloads and retains transport negotiation in Vary", async () => {
    const deps = dependencies();
    const disabled = await handlePheweb2ApiRequest(request("/phenotypes/trait/group/download"), { ...deps, exportsEnabled: () => false });
    expect(disabled.status).toBe(404);
    expect(deps.download).not.toHaveBeenCalled();
    isPrivate(disabled);
    const enabled = await handlePheweb2ApiRequest(request("/phenotypes/trait/group/download"), deps);
    expect(enabled.status).toBe(200);
    expect(deps.download).toHaveBeenCalledWith(expect.any(NextRequest), "trait", "group");
    expect(enabled.headers.get("vary")).toBe("Accept-Encoding, Cookie");
    isPrivate(enabled);
  });

  it("bounds and validates batch bodies before executing reads", async () => {
    const deps = dependencies();
    for (const [body, status] of [["{", 400], [" ".repeat(65537), 413]] as const) {
      const response = await handlePheweb2ApiRequest(request("/phenotypes/variants", { method: "POST", headers: { "content-type": "application/json" }, body }), deps);
      expect(response.status).toBe(status);
      isPrivate(response);
    }
    const media = await handlePheweb2ApiRequest(request("/phenotypes/variants", { method: "POST", body: "{}" }), deps);
    expect(media.status).toBe(415);
    expect(deps.batch).not.toHaveBeenCalled();
    const response = await handlePheweb2ApiRequest(request("/phenotypes/variants", { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body: '{"trait.group":["1-100-A-G"]}' }), deps);
    expect(response.status).toBe(200);
    expect(deps.batch).toHaveBeenCalledWith({ "trait.group": ["1-100-A-G"] }, { signal: expect.any(AbortSignal) });
    isPrivate(response);
  });

  it("returns useful typed failures without exposing filesystem details", async () => {
    const deps = dependencies();
    deps.load.mockRejectedValue(new Pheweb2ApiError(422, "source_invalid", "The source summary is invalid."));
    const response = await handlePheweb2ApiRequest(request("/phenotypes"), deps);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ data: [], error: "source_invalid", message: "The source summary is invalid." });
    isPrivate(response);
  });

  it("maps invalid indexed scientific values to a private source-invalid response", async () => {
    const deps = dependencies();
    deps.load.mockRejectedValue(Object.assign(new TypeError("invalid value under /private/research/source.tsv"), { code: "SOURCE_INVALID" }));
    const response = await handlePheweb2ApiRequest(request("/variant/1-100-A-G/group"), deps);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "source_invalid" });
    isPrivate(response);
  });

  it("gives bounded data-service overloads a retry hint", async () => {
    const deps = dependencies();
    deps.load.mockRejectedValue(new Pheweb2ApiError(503, "service_busy", "The data service is busy."));
    const response = await handlePheweb2ApiRequest(request("/phenotypes/trait/group/filter"), deps);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    isPrivate(response);
  });

  it("rejects unsupported methods and serves a source-independent contract description", async () => {
    const deps = dependencies();
    const method = await handlePheweb2ApiRequest(request("/phenotypes", { method: "DELETE" }), deps);
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
    isPrivate(method);
    const docs = await handlePheweb2ApiRequest(request("/docs"), deps);
    expect(await docs.json()).toMatchObject({ version: "1", batchLimits: { series: 16, variants: 128 } });
    expect(deps.load).not.toHaveBeenCalled();
  });
});
