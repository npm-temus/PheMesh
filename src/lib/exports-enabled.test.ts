import { afterEach, describe, expect, it, vi } from "vitest";
import { exportsEnabled } from "@/lib/exports-enabled";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("exportsEnabled", () => {
  it.each([undefined, "", "   "])("is ON when the variable is unset or blank (%j)", (value) => {
    vi.stubEnv("EXPORTS_ENABLED", value);
    expect(exportsEnabled()).toBe(true);
  });

  it.each(["true", "TRUE", " True ", "1", "yes", "on"])("is ON for %j", (value) => {
    vi.stubEnv("EXPORTS_ENABLED", value);
    expect(exportsEnabled()).toBe(true);
  });

  it.each(["false", "FALSE", " False ", "0", "no", "off"])("is OFF for %j", (value) => {
    vi.stubEnv("EXPORTS_ENABLED", value);
    expect(exportsEnabled()).toBe(false);
  });

  it("is read on every call, so a change takes effect without a rebuild", () => {
    vi.stubEnv("EXPORTS_ENABLED", "false");
    expect(exportsEnabled()).toBe(false);
    vi.stubEnv("EXPORTS_ENABLED", "true");
    expect(exportsEnabled()).toBe(true);
  });

  it("fails CLOSED on a value it does not recognise, and says so once", async () => {
    // A fresh module, so the warn-once memory is not shared with other tests.
    vi.resetModules();
    const { exportsEnabled: fresh } = await import("@/lib/exports-enabled");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    vi.stubEnv("EXPORTS_ENABLED", "flase");
    expect(fresh()).toBe(false);
    expect(fresh()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe('[exports] EXPORTS_ENABLED="flase" is not true or false; downloads and exports are OFF.');

    // A different bad value is a different mistake: warn again.
    vi.stubEnv("EXPORTS_ENABLED", "maybe");
    expect(fresh()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("does not warn for a recognised value", async () => {
    vi.resetModules();
    const { exportsEnabled: fresh } = await import("@/lib/exports-enabled");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const value of ["true", "false", "", "off"]) {
      vi.stubEnv("EXPORTS_ENABLED", value);
      fresh();
    }
    expect(warn).not.toHaveBeenCalled();
  });
});
