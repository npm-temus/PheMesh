import { describe, expect, it } from "vitest";

import sampleDeclarations from "../../examples/ancestries.sample.json";
import { buildAncestryRegistry } from "@/lib/ancestry";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import { parseAncestryDeclarations } from "@/lib/pheweb/ancestry-declarations";

describe("the sample release's deployable ancestry metadata", () => {
  it("preserves the UI fixture's order, labels, colours and pooling without private data", () => {
    const declarations = parseAncestryDeclarations(sampleDeclarations);
    const registry = buildAncestryRegistry(declarations.map(({ id }) => id), declarations);
    expect(registry.ancestries).toEqual(SAMPLE_ANCESTRIES);
  });
});
