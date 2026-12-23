-- Only for the empty, disposable local Supabase test stack.
-- Match the existing comment fields, the read-only public view and the
-- member/block checks over one synthetic event. No real locations or profiles.
CREATE TABLE public.events(id uuid PRIMARY KEY, organizer_id uuid NOT NULL);
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.events TO authenticated;
CREATE POLICY visible_event ON public.events FOR SELECT TO authenticated USING(true);
ALTER TABLE public.event_comments
 ADD COLUMN event_id uuid NOT NULL REFERENCES public.events(id),
 ADD COLUMN user_id uuid NOT NULL,
 ADD COLUMN body text NOT NULL,
 ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
GRANT SELECT ON public.event_comments TO anon;
GRANT INSERT,DELETE ON public.event_comments TO authenticated;
CREATE POLICY comment_read ON public.event_comments FOR SELECT TO anon,authenticated USING(true);
CREATE POLICY comment_visible ON public.event_comments AS RESTRICTIVE FOR SELECT TO authenticated
 USING(private.visit_pair_allowed((SELECT auth.uid()),user_id)
  AND EXISTS(SELECT 1 FROM public.events e WHERE e.id=event_comments.event_id));
CREATE POLICY comment_create ON public.event_comments FOR INSERT TO authenticated
 WITH CHECK(user_id=(SELECT auth.uid()));
CREATE POLICY comment_allowed ON public.event_comments AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(NOT (SELECT private.account_is_suspended()) AND EXISTS(
 SELECT 1 FROM public.events e WHERE e.id=event_comments.event_id
 AND private.visit_pair_allowed((SELECT auth.uid()),e.organizer_id)));
CREATE POLICY comment_remove ON public.event_comments FOR DELETE TO authenticated
 USING(user_id=(SELECT auth.uid()));
-- Live DM TRUNCATE has already been removed.
REVOKE TRUNCATE ON public.direct_messages FROM anon,authenticated;
