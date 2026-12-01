## Summary

<!-- Describe what this pull request changes and why. -->

## Scientific & architecture checklist

- [ ] No private cohort data, credentials, or `.env*.local` files are included.
- [ ] Genome-build separation (`GRCh37` vs `GRCh38`), scale partitioning, sample-overlap guards, and exact-statistic reporting are preserved.
- [ ] Layer boundaries respected (`src/lib/` independent of `src/features/` and `src/app/`; no `scripts/` imports inside `src/`).
- [ ] Documentation updated (`README.md`, `docs/`, `CHANGELOG.md`) where user-facing behavior or contracts changed.

## Verification

- [ ] `npm run test:inventory`
- [ ] `npm test`
- [ ] `npm run lint`
- [ ] `npm run typecheck`
- [ ] `npm run build`
- [ ] `npm run test:smoke`
- [ ] `uv lock --check && uv run --frozen --group docs mkdocs build --strict` *(if docs/config changed)*
