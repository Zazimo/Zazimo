# Activity covers: staged release checklist

- [x] Initial draft PR passed seven GitHub workflow runs on its initial head.
- [x] Protect replacement/removal against stale metadata, confirm affected row, isolate photo identity updates, verify re-encoded JPEG output, add no-referrer attribute and include 11 isolated regression cases in CI.
- [x] Provide a manual, opt-in multi-account staging test. It checks real JPEG bytes, non-owner/guest access, unpublished photos, overwrites, stale deletion, cleanup and replacement. The shared-account workflow now serializes across refs.
- [ ] Run the staging migration and the opt-in workflow on a separately provisioned project. The project inventory at review time contained no separate staging project or development branch; no project or paid branch was created. Production was not changed.
- [ ] Verify image decode/format and dimension limits for direct API uploads, browser mobile upload flow, blocked-user behavior, and group privacy separately. Never broaden storage visibility to compensate for a failed test.
- [ ] Implement and test a privileged cleanup process via the Storage API, not direct deletion of storage.objects. Unpublished uploads and files left after event deletion can be identified by comparing object paths with published metadata. Do not delete based on a single snapshot or age alone: use a grace period, a second check immediately before deletion, and a concurrency strategy that prevents a newly published file from being removed. Dry-run with synthetic fixtures first, bound batches, log counts without paths or signed URLs, and do not expose credentials to clients.
- [ ] Signed URLs have a 60-second lifetime; previously issued links cannot be instantly revoked. Confirm expected privacy semantics and avoid storing or logging signed URLs.
- [ ] Do not merge or deploy before staging permissions, cleanup, and mobile/browser tests pass.

To run the new test: apply the reviewed draft to a dedicated staging project, configure the existing staging environment and its synthetic accounts, dispatch **Staging integration tests** with `event_covers` enabled. The existing production-project denylist and explicit staging guard remain in force. The test removes its own synthetic fixtures only. No runtime credentials are added to the repository.
