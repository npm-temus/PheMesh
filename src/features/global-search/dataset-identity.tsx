import Link from "next/link";
import { Database, ExternalLink } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import type { Dataset } from "@/lib/datasets";
import { ancestryDotClass } from "./badges";
import { splitSourceLabel } from "./format";
import styles from "./global-search.module.css";

/**
 * What both dataset tables open a row with: the linked name (and a "Local" badge for the mounted release),
 * the ancestry and modality badges, and the description. `children` sits beside the name (the results table's
 * build badge). No directive: the server results table renders it as a server component, and the client
 * directory bundles it.
 */
export function DatasetIdentity({
  dataset,
  href,
  children,
}: {
  dataset: Pick<Dataset, "name" | "source" | "ancestryGroup" | "modality" | "description">;
  href: string;
  children?: ReactNode;
}) {
  return (
    <>
      <div className={styles.identity}>
        <div className={styles.datasetTitleGroup}>
          <Link href={href} prefetch={false} className={styles.datasetLink}>
            {dataset.name}
          </Link>
          {dataset.source === "local" ? (
            <span className={styles.accessBadge}>
              <Database size={11} strokeWidth={1.8} aria-hidden="true" />
              Local
            </span>
          ) : null}
        </div>
        {children}
      </div>
      {dataset.ancestryGroup !== "Unverified" ? (
        <div className={styles.metaBadges}>
          <span className={styles.ancestryBadge}>
            <span
              aria-hidden="true"
              className={`${styles.ancestryDot} ${ancestryDotClass(dataset.ancestryGroup)}`}
            />
            {dataset.ancestryGroup}
          </span>
          <span className={styles.modalityBadge}>{dataset.modality}</span>
        </div>
      ) : null}
      <p className={styles.studyDescription}>{dataset.description}</p>
    </>
  );
}

/** A public source's host/path label as a new-tab link that can wrap at its dots and slashes. */
export function SourceLink({ url, label }: { url: string; label: string }) {
  const parts = splitSourceLabel(label);
  const head = parts.slice(0, -1);
  const tail = parts[parts.length - 1] ?? label;
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {head.map((part, index) => <Fragment key={index}>{index ? <wbr /> : null}{part}</Fragment>)}
      {head.length > 0 ? <wbr /> : null}
      <span className={styles.sourceTail}>
        {tail}
        <ExternalLink size={10} aria-hidden="true" />
      </span>
      <span className="sr-only"> (opens the source site in a new tab)</span>
    </a>
  );
}
