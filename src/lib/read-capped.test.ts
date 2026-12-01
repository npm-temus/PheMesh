import { describe, expect, it, vi } from "vitest";
import { readCapped } from "./read-capped";

function streamedResponse(
  chunks: Uint8Array[],
  options: { onPull?: (index: number) => void; onCancel?: () => void | Promise<void> } = {},
): Response {
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      options.onPull?.(index);
      controller.enqueue(chunks[index++]);
    },
    cancel() {
      return options.onCancel?.();
    },
  });
  return new Response(stream);
}

describe("readCapped", () => {
  it("reads an empty or null body as zero bytes", async () => {
    await expect(readCapped(new Response(null), 0)).resolves.toEqual({ text: "", bytes: 0 });
    await expect(readCapped(new Response(""), 0)).resolves.toEqual({ text: "", bytes: 0 });
  });

  it("accepts a payload at the exact byte limit and rejects one byte over", async () => {
    const payload = "αβγ!"; // 3 * 2 + 1 = 7 UTF-8 bytes, 4 UTF-16 code units
    expect(new TextEncoder().encode(payload).byteLength).toBe(7);

    await expect(readCapped(new Response(payload), 7)).resolves.toEqual({
      text: payload,
      bytes: 7,
    });
    await expect(readCapped(new Response(payload), 6)).resolves.toBeNull();
  });

  it("concatenates multi-chunk streams before decoding split UTF-8 sequences", async () => {
    const encoded = new TextEncoder().encode("gene:β-globin🧬");
    const chunks = [encoded.subarray(0, 6), encoded.subarray(6, 13), encoded.subarray(13)];

    await expect(readCapped(streamedResponse(chunks), encoded.byteLength)).resolves.toEqual({
      text: "gene:β-globin🧬",
      bytes: encoded.byteLength,
    });
  });

  it("cancels the reader immediately once streamed bytes exceed the cap and stops pulling", async () => {
    const pulls: number[] = [];
    const onCancel = vi.fn();
    const chunks = [
      new Uint8Array(4).fill(0x61),
      new Uint8Array(5).fill(0x62),
      new Uint8Array(4).fill(0x63),
    ];

    const result = await readCapped(
      streamedResponse(chunks, { onPull: (i) => pulls.push(i), onCancel }),
      8,
    );

    expect(result).toBeNull();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(pulls).not.toContain(2);
  });

  it("returns null cleanly even when reader cancellation rejects", async () => {
    const cancel = vi.fn(async () => {
      throw new Error("cancel failed");
    });
    const read = vi.fn(async () => ({ done: false as const, value: new Uint8Array(10) }));
    const fakeResponse = {
      body: { getReader: () => ({ read, cancel }) },
    } as unknown as Response;

    await expect(readCapped(fakeResponse, 5)).resolves.toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("propagates stream abort/error rejections to the caller", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(abortError);
      },
    });

    await expect(readCapped(new Response(stream), 1024)).rejects.toBe(abortError);
  });

  it("falls back to response.text() when response.body is undefined", async () => {
    const within = {
      body: undefined,
      text: async () => "oké",
    } as unknown as Response;
    const over = {
      body: undefined,
      text: async () => "oké!",
    } as unknown as Response;

    await expect(readCapped(within, 4)).resolves.toEqual({ text: "oké", bytes: 4 });
    await expect(readCapped(over, 4)).resolves.toBeNull();
  });
});
