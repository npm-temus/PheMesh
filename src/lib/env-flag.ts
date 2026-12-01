import "server-only";

const ON = new Set(["true", "1", "yes", "on"]);
const OFF = new Set(["false", "0", "no", "off"]);

/** The last unrecognised value each variable warned about: a bad value is reported once, a different one again. */
const warnedAbout = new Map<string, string>();

/**
 * A switch that is ON unless the environment turns it off, for a control that has
 * always been on and is now operator-adjustable: unset or blank is on, `true 1 yes
 * on` are on, `false 0 no off` are off (case and surrounding space ignored).
 *
 * Anything else is OFF, with one warning per distinct bad value. These switches
 * guard data leaving the app, so `flase` quietly leaving it open is the worse way
 * to get a typo wrong; the opposite mistake is loud, since the feature vanishes and
 * someone looks. The warning reads `[tag] NAME="value" is not true or false;
 * <consequence>.`
 *
 * Read on every call, never cached: the Docker image is built once and handed its
 * environment at run time. Hence not `NEXT_PUBLIC_`, which inlines at `next build`.
 */
export function enabledUnlessOff(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  warning: Readonly<{ tag: string; consequence: string }>,
): boolean {
  const configured = env[name]?.trim() ?? "";
  const value = configured.toLowerCase();
  if (value === "" || ON.has(value)) return true;
  if (OFF.has(value)) return false;
  if (warnedAbout.get(name) !== configured) {
    warnedAbout.set(name, configured);
    console.warn(`[${warning.tag}] ${name}=${JSON.stringify(configured)} is not true or false; ${warning.consequence}.`);
  }
  return false;
}
