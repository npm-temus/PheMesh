# PheMesh

PheMesh is a live, statistically governed federated GWAS and PheWAS analysis
engine presenting pre-computed genome-wide association results through
phenotype Manhattan and QQ plots, variant PheWAS, gene summaries, regional LD
views, cross-biobank global search (`/search`), live allele-aligned
cross-biobank variant comparisons (`/variants/compare`), zero-overlap Maximal
Independent Subset (MIS) heterogeneity decomposition, 5-state Zhong–Prentice
cross-ancestry transferability, and live 500 kb cross-build Wakefield
`coloc.abf` with joint `SNP.PP_H4` credible-set narrowing (`/api/variants/coloc`).
Researchers can browse an optional local PheWeb release alongside 19 live
public GWAS releases (20 datasets total) within the same application.

## What this project is for

PheMesh connects two questions: **which variants are associated with a trait?**
and **which traits are associated with a variant?** Gene and regional views help
researchers inspect the surrounding evidence.

It is intended for researchers and collaborators reviewing existing
summary-statistic results. Dataset selection, source labels, genome builds, and
provenance help keep results tied to the study that supplied them. The app
supports evidence exploration; an association does not establish causation.

## Follow a result

1. Choose a study and check its genome build.
2. Find a phenotype and select an available analysis group.
3. Inspect the Manhattan plot, candidate loci, and variant statistics.
4. Open a regional view, follow the variant's PheWAS across traits, or compare the variant across all 20 registered GWAS datasets at `/variants/compare`.
5. Compare groups within a stratified study, or share/export the supplied evidence.

The [user guide](using-the-browser.md) walks through these steps.

## Choose your starting point

| I want to… | Start here |
| --- | --- |
| Try PheMesh with zero local data | [Public Demo & Reviewer Guide](reviewer-demo.md) |
| Search, compare groups, export, or share a result | [Using PheMesh](using-the-browser.md) |
| Understand study selection and genome builds | [Datasets](datasets.md) |
| Configure a mounted PheWeb release and runtime switches | [Data and configuration](data-and-configuration.md) |
| Run the app or contribute documentation | [Development](development.md) |
| Deploy the application | [Deployment guide](deployment/index.md) |
| Investigate health failures or roll back a release | [Operations](deployment/operations.md) |

## System at a glance

```mermaid
flowchart LR
    U["Researcher"] --> APP["Next.js application (PheMesh)"]
    APP --> DATA["Read-only mounted<br/>PheWeb output tree"]
    APP --> PUBLIC["Allowlisted public sources<br/>PheWeb 1 / PheWeb 2 / FinnGen / Cloud Tabix"]
    APP --> OPTIONAL["Optional annotation<br/>and variant services"]
```

PheMesh runs a standalone Node.js server. Local results are read from a
filesystem mount; public studies are requested on demand. The documentation
itself builds to a separate static site.

> **Local dataset provenance needs evidence.** The local registry entry defaults
> to **Local dataset** with `identityStatus: "unverified"`. A display name or
> ancestry label does not establish the files' cohort of origin. Supply
> confirmed provenance and methods in `dataset.json` beside `pheno-list.json`
> before making study-specific claims.

## Documentation quick start

Install [uv](https://docs.astral.sh/uv/getting-started/installation/), then run
these commands from the repository root:

```bash
uv sync --frozen --group docs
uv run --frozen --group docs mkdocs serve
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Build and validate the site:

```bash
uv run --frozen --group docs mkdocs build --strict
```

The generated site is in `site/`. The [documentation workflow](development.md#documentation-checks)
builds the same output and saves it as a GitHub Actions artifact. Hosting the
documentation and deploying the research application are separate operations.
