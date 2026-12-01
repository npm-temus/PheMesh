<!--
SAMPLE RELEASE NOTES FIXTURE.
This file provides a format-validated release notes example tested by
`src/lib/release-notes-source.test.ts` and is NEVER automatically attached to a
mounted dataset or bundled into production standalone builds.

TO PUBLISH DATASET-SPECIFIC RELEASE NOTES ON A LIVE DEPLOYMENT
1. Place a Markdown file inside your mounted `$PHEWEB_DATA_DIR` tree and point
   `dataset.json`'s `"releaseNotesFile"` field at its relative path (e.g.
   `"releaseNotesFile": "release-notes.md"`).
2. List releases newest first; the first heading is shown as "Current release".

## v1.1 - 2026-11-02
- First note.
- Second note.

FORMAT
- Releases are listed newest first. A heading is "## <version> - <YYYY-MM-DD>".
- A note is one bullet starting with "- ". To wrap a long note onto a second
  line, indent that line by two spaces.
- Inside a note you can use **bold**, `code` and [links](https://example.org).
  Links must start with https://, http:// or mailto:.
- A line starting with "> " is a notice, shown above the earlier releases (it
  is how an archive link can be shown). It can stay where it is: its position
  in the file does not matter.
- Anything else is rejected, so a typo cannot quietly drop a note.
-->

# Release notes

> Example archive notice linking to [example.org](https://example.org).

## v1.0 - 2026-07-29

- Initial sample release notes fixture for format validation.
- Included variant consequence annotations with support for filtering by allele frequency, variant type, and annotations.
- Reference and alternate/effect allele labels follow the source PheWeb summary statistics consistently across phenotypes.
- Variants annotated with rsID (dbSNP) and nearest gene (GENCODE).

## v0.1 - 2025-04-10

- Initial release of GWAS summary statistics for sample phenotypes.
- Supports multi-ancestry exploration alongside single-cohort GWAS summaries.
