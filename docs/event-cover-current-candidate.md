# Reconciled private activity covers (#52): isolated candidate only

The canonical old #52 head 3c529a9530e58a17063bf180b86d488940ffe8fd contains the validated JPEG upload gateway, fixed-lifetime read gateway, private Storage metadata/retirement and cleanup. Its divergent historical HTML is **not** merged; only the relevant cover module and audited server artifacts are reconciled onto current integration. Three SQL bodies are exact original blobs under versioned `supabase/release-candidates` files, in this order:

1. 20270101100000_event_cover_photos.sql
2. 20270101100001_event_cover_upload_gateway.sql
3. 20270101100002_event_cover_read_gateway.sql

These are not automatic migrations. Never deploy from this branch by copying an old PR over main. Existing attachments retain their separate private bucket and policies. Old staging guard deliberately denies production, and no deployment or cleanup job is activated.

The default HTML flag `EVENT_COVER_ENABLED=false` presents no cover management or gateway reads. The isolated browser fixture replaces only that flag and declared endpoint in an ephemeral served copy to test actual persistence with the existing gateway factories. The gateway's independent-staging URL validation remains exactly as tested; the local adapter checks an explicit fictional origin then forwards only to the disposable loopback API. No hosted credentials or browser traffic beyond loopback.

Owner may add, replace or remove the optional cover **after creating** a normal non-group activity using Manage photo. The current idempotent activity editor remains unchanged (the existing local preview does not upload). A viewer can see an eligible signed image, not edit it; group and guest paths retain category-only behavior. Immutable object lifecycle, authorized metadata and cleanup are the tested old #52 chain. Cover image DOM source is discarded on the conservative fixed 60-second lease from read dispatch, rerender, pagehide, offline and account retirement. This cannot recall downloaded content or revoke an already-issued URL before its own expiry.

Before any actual release: confirm exact current catalog and scope, separately authorize the versioned migration chain and compatible deployed gateways/cleanup for a dedicated environment, check actual hosted RLS/Storage/API/cache behavior, then review and explicitly enable the feature. Physical devices and hosted practical tests remain deferred to the final beta stage. No production, staging or billing change is authorized by this draft.
