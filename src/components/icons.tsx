import type { ReactNode, SVGProps } from "react";

/**
 * Outline icons for the landing page's quick-access cards. lucide has no
 * phenotype or GWAS-hit glyph, so these are drawn on lucide's grid (24x24, 2px
 * round stroke) to sit beside the lucide icons used elsewhere.
 *
 * Colour comes from `currentColor`: QuickLinkCard tints its badge brand purple,
 * and a fixed colour here would ignore that. Size is a width/height attribute
 * rather than a utility class, so the icon does not depend on the stylesheet.
 * They are decorative -- the card's title is its accessible name.
 */
export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  /** Rendered edge length in px. */
  size?: number;
}

function Icon({ size = 24, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/**
 * A rounded clinical trait card containing a biomarker pulse wave above two
 * trait-catalogue rows. A phenotype here is a measured human trait or clinical
 * condition; the waveform pairs biomedical measurement with the list of traits
 * surfaced by the phenotype catalogue.
 */
export function PhenotypeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.5" y="2" width="17" height="20" rx="2.5" />
      <path d="M7 9.25h1.75l1.55-3.5 2.75 6.5 1.6-3H17" />
      <path d="M8 15.25h.01" />
      <path d="M11.5 15.25h4.75" />
      <path d="M8 18.5h.01" />
      <path d="M11.5 18.5h4.75" />
    </Icon>
  );
}

/**
 * A Manhattan plot peak breaking above a dashed genome-wide significance
 * threshold, crowned with a 4-point sparkle star above two lower background
 * signals. Visually represents genome-wide significant GWAS top hits without
 * falling back to a generic bullseye.
 */
export function HitIcon(props: IconProps) {
  return (
    <Icon {...props}>
      {/* Baseline and low background signals below the significance threshold. */}
      <path d="M3 21h18" />
      <path d="M6.5 21v-2.5" />
      <path d="M17.5 21v-4" />
      {/* Dashed genome-wide significance threshold, broken cleanly around the peak. */}
      <path d="M3 14h1.75" />
      <path d="M7.5 14h1.5" />
      <path d="M15 14h1.5" />
      <path d="M19.25 14H21" />
      {/* Lead Manhattan peak rising past the threshold, crowned by a 4-point star. */}
      <path d="M12 21V11.25" />
      <path d="M12 1.75q.85 2.65 3.5 3.5-2.65.85-3.5 3.5-.85-2.65-3.5-3.5 2.65-.85 3.5-3.5Z" />
    </Icon>
  );
}

/**
 * Two overlapping cohort rings enclosing a solid central intersection lens.
 * Visually represents phenotypes shared across multiple biobanks without using
 * a generic AI sparkle glyph.
 */
export function SharedTraitsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8.25" cy="12" r="6.75" />
      <circle cx="15.75" cy="12" r="6.75" />
      <ellipse cx="12" cy="12" rx="1.15" ry="2.7" fill="currentColor" stroke="none" />
    </Icon>
  );
}
