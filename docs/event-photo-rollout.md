# ZAZIMO — event photo rollout and security gates

Status: design prepared; NOT deployed to production database.

## Findings (2026-12-15)
- public.events has no photo column. The current photo input is a local preview only.
- Storage buckets: avatars (public), community-photos (private), event-attachments (private).
- No explicit storage.objects RLS policies were returned by inspection. Never make event-attachments public: it may contain private files.
- Events SELECT is authenticated-only; event photos must not silently widen visibility beyond event access.

## Proposed implementation
1. Create a dedicated **event-public-photos** bucket with file-size 5 MB and MIME allowlist image/jpeg, image/png, image/webp. No overwrite; unique object paths.
2. Add nullable events.cover_photo_path text (not a user-controlled arbitrary URL), with database constraints for a path prefixed by event UUID and no traversal.
3. Only the owning organizer can INSERT/DELETE storage objects, and only under a path belonging to an event they own. Do not rely on metadata claims. A coordinator may edit event details but must not automatically gain image ownership rights.
4. Use private bucket and authenticated signed URLs if visibility must match authenticated event visibility. Do not publish a public bucket while event listing requires login.
5. Upload only after successful event creation; on failure show an explicit error, and avoid orphaned objects. Store the path on the event only after upload succeeds.
6. Replace image: upload new unique path, update event after successful upload, delete old object after commit. Remove image: clear event path first, then delete owned object. Retry cleanup safely.
7. Display cover photo on activity cards and upcoming spotlight only if permitted and a valid image exists; fallback to category illustration otherwise. Never imply stock images are photos of real events.
8. Strip EXIF/location metadata before upload, use image decode/re-encode where supported; sanitize MIME, extension, file size and image dimensions server-side where possible. Provide user reporting and removal.
9. Clearly tell uploader that an image for a public activity will be shown to eligible viewers, and require that they have rights to publish recognizable people.

## Acceptance checks
- Organizer can add, replace, remove own event image.
- Other user cannot modify another event's image or upload to another event's path.
- Unauthenticated visitor cannot read private event photos.
- Deleting an event does not expose stale photos; cleanup process is documented.
- No change to existing event records, chats, GPS or community-photos permissions.
- Mobile previews and invalid file types work.
- Regression tests for activity create/edit, category filters, spotlight, and access control pass.

**Release gate:** Do not enable upload or public display until RLS/storage policies, visibility rules, and end-to-end tests pass.
