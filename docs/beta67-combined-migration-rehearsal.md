# #67 combined release rehearsal

Test-only compatibility gate, ordered #70/#71 waitlist, #75/#40 photo-like quota, #76/#55 unified contact quota, #81 member education. Excludes GPS and cover. Reuses existing real Auth baseline and catalog-informed standalone fixture fragments. Inputs from independent PRs #76 926895f6df77af8a513b7bcfa1bb234c9f21ef0f and #81 0eab7190537adcdd29049a1e584dcf08478d0c22 are pinned under tests, not automatic migrations; compare to the future integrated candidate before release.

Exact Git blob IDs:
- supabase/release-candidates/20270101075100_event_waitlist.sql: faee1b5f4ab51454269705f0f2163b034ca97099
- supabase/drafts/photo_like_quota_after_insert.sql: 10d0ea1c26ef3d30d0b6f7ac5e7303e80444312f
- tests/db/beta67-release-inputs/20270101084000_unified_contact_on_accept.sql: 11b5e2a6870a140434294a6f6ae19c9e0b8e6266
- tests/db/beta67-release-inputs/20270101094000_member_education.sql: 74a63fcbc280eaeaf2b8b141d307038b95e53652
- tests/db/beta67-release-inputs/member-education-fixture.sql: 423b85d2ded61473f83352a05b699aa7cf7c3c06

One disposable GitHub runner Supabase, synthetic real Auth identities, pre-existing attendance, message and like ledgers, transactional rollback before separate commits of original candidate files, same-user cross-feature positive outcomes and independent quota checks. Catalog-informed application fixtures are not a hosted schema dump; unrelated relationship matching in the fixture is not modeled. No hosted/physical acceptance, production/staging data, migration or deployment approval is implied. Review candidate order, exact hashes, production prerequisites, hosted acceptance and operational rollback separately before release.
