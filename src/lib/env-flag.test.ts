import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The parsing rules and the wording are pinned through the two switches built on this
 * (`exports-enabled.test.ts`, `portal.test.ts`). What belongs here is what only the
 * SHARED helper can get wrong: its warn-once memory is per variable.
 */
describe("enabledUnlessOff", () => {
  const say = (name: string) => ({ tag: "test", consequence: `${name} is OFF` });

  it("reports a bad value once per variable, so one switch's typo does not silence another's", async () => {
    vi.resetModules(); // a fresh warn-once memory
    const { enabledUnlessOff } = await import("@/lib/env-flag");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(enabledUnlessOff({ ALPHA: "flase" }, "ALPHA", say("alpha"))).toBe(false);
    expect(enabledUnlessOff({ BETA: "flase" }, "BETA", say("beta"))).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenNthCalledWith(1, '[test] ALPHA="flase" is not true or false; alpha is OFF.');
    expect(warn).toHaveBeenNthCalledWith(2, '[test] BETA="flase" is not true or false; beta is OFF.');

    // Each is now remembered, and a different bad value for one of them is a different mistake.
    expect(enabledUnlessOff({ ALPHA: "flase" }, "ALPHA", say("alpha"))).toBe(false);
    expect(enabledUnlessOff({ BETA: "flase" }, "BETA", say("beta"))).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(enabledUnlessOff({ ALPHA: "nope" }, "ALPHA", say("alpha"))).toBe(false);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("reads the environment it is handed, not process.env", async () => {
    vi.resetModules();
    const { enabledUnlessOff } = await import("@/lib/env-flag");
    vi.stubEnv("ALPHA", "false");
    expect(enabledUnlessOff({}, "ALPHA", say("alpha"))).toBe(true);
    expect(enabledUnlessOff({ ALPHA: "off" }, "ALPHA", say("alpha"))).toBe(false);
    vi.unstubAllEnvs();
  });
});
