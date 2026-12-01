# Operations and troubleshooting

## Readiness and monitoring

When serving a mounted local release, configure container and load-balancer
health checks to probe `/api/health`. It returns 200 with `ok` and `ready` true
only when its lightweight local checks pass; otherwise it returns 503 (for
public-only deployments without a local mount, set
`PHEMESH_ALLOW_ZERO_LOCAL_DATA=true` so `/api/health` reports
`mode: "public-only"`, or probe `/` as in `docker-compose.demo.yml`).

The probe checks the local catalog and first series/index pair, plus catalog
staleness. It does not scan every file or test public upstream sources, exports,
or annotation providers. Public browsing can work while local readiness fails,
but the default image health policy will still mark that container unhealthy
(for zero-data public deployments, override the health check to probe `/`, as
in `docker-compose.demo.yml`).

Monitor:

- Container restarts, HTTP errors, and request latency.
- Memory and CPU during cold scans and bursts of distinct phenotype queries.
- Scan-cache disk usage and private writable-directory permissions.
- Network/filesystem mount throughput and cold versus warm read performance.
- External-source timeouts and retryable scan overload separately from invalid-source failures.

Check a known result in addition to infrastructure health. Confirm its dataset,
group, release, plot, and export. A streamed error page can return HTTP 200.

## Release application code

1. Run the [application tests and production smoke test](../development.md#application-verification).
2. Build the container image with the pinned Node version and an immutable tag/digest.
3. Record the previous image digest, data path, and runtime environment settings.
4. Start the replacement container/process pointing at the read-only data mount.
5. Check `/api/health`, public pages, local plots, and exports.
6. Retain the previous image tag/digest for rollback.

Keep the image's Node version and `.nvmrc` aligned. When changing that
version, run the application checks again. Saved scan entries include the
V8 version; old entries can be rebuilt.

## Release local data

1. Stage a complete new tree in a separate final filesystem directory.
2. Validate phenotype declarations, groups, assembly, provenance, all expected series/index pairs, and lookup artifacts.
3. Generate the optional manifest at that final destination while no writers are active.
4. Freeze the tree; optionally warm a private cache with the pinned runtime.
5. Switch `PHEWEB_DATA_DIR` / the read-only volume mount to the new release directory and restart the server cleanly.
6. Check the expected local plots, groups, and exports.
7. Retain the previous tree and image for rollback.

The process keeps its local catalog in memory. Replacing files while it is
running can mix an old catalog with new files and cause health checks to fail.
Always stage into a new directory and replace the running container/process.

The manifest records file hashes. Keep the custodian's data checks, release
approval, and provenance with the release too.

Public study responses can change without a local data deployment. Their
`live_fingerprint` and per-result snapshots describe the current evidence;
share links do not archive historical responses.

## Roll back

Start the previously recorded image digest pointing at the previous immutable
data directory and environment settings, then repeat the health, plot, and
export checks. A rollback only works if the old image, immutable data directory,
and configuration remain available. Never delete the prior release until its
retention and recovery window ends.

## Cache management

The scan cache is derived association data, not the source release. The default
location is `/app/.next/cache/pheweb-scans` in the image; override it with
`PHEWEB_SCAN_CACHE_DIR` when a separate private writable volume is needed.

The owned disk cache is capped at 128 files (configurable via
`PHEWEB_SCAN_CACHE_MAX_ENTRIES`) / 2 GiB and expires entries after seven days
of inactivity. Removing its generated snapshots causes cold recomputation.
Perform manual maintenance while writers are stopped.

A process interrupted while holding `.scan-cache.lock` does not block source
reads; abandoned locks older than 60 seconds are automatically reclaimed by the
next writer (`src/lib/pheweb/scan-cache.ts`). Manual removal of
`.scan-cache.lock` is only needed if filesystem errors persist, and only while
all writers are stopped.

Public response caches are per-process, memory-only, and cleared by a restart.
They are independent from the private persistent scan cache.

## Troubleshooting

| Symptom | Check and action |
| --- | --- |
| `/api/health` returns `no_valid_release` | Confirm `PHEWEB_DATA_DIR` contains the root declarations and generated tree, permissions allow reads, and the first declared series has both files |
| Running container becomes unready after a data copy | Check catalog staleness; mount an immutable new directory in a fresh container/process |
| Public pages work but the container never becomes healthy | The default `/api/health` probe requires a valid local tree; supply the mount, set `PHEMESH_ALLOW_ZERO_LOCAL_DATA=true` for public-only hosting, or probe `/` as in `docker-compose.demo.yml` |
| Container exits with architecture error | Match the built image platform to the host CPU architecture (`linux/amd64` vs `linux/arm64`) |
| Docker build rejects the Node version | Refresh the pinned digest and `.nvmrc` together, then revalidate |
| Private cache gets permission denied | Use a writable private directory owned by the image's `node` user |
| Public source is unavailable | Check egress, DNS, upstream status, response limits, and selected-study assembly/contract |
| Regional association points load without a layer | Check the optional annotation switch/provider; missing layers are independent from association evidence |
| Export returns 404 | Confirm exports are enabled and the selected view supports the requested format |
| Export returns 409 | Refresh the page and regenerate its snapshot-bearing link |
| Filter/scan returns 503 or 504 | Observe queue/CPU pressure, honor retry guidance, and consider cache warming or capacity changes |
| Source response returns 422 | Validate the source artifact/fields; retries cannot repair invalid scientific input |
| Compatible API returns 501 | Supply the required prepared artifact or document the unavailable capability |
| A missing result has HTTP 200 | Inspect rendered ready/error content; the response may already have been streaming |

## Operational ownership

Record who operates the deployment, any upstream access proxy, local data
releases, and incident response. Keep recovery instructions and retention
periods alongside that record. For an incident, save the URL, timestamp,
dataset/group, image digest, and error.
