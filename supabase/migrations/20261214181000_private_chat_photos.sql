create table public.chat_photos (
 message_id uuid primary key references public.direct_messages(id) on delete cascade,
 author uuid not null, viewer uuid not null,
 jpeg text not null check(length(jpeg) between 16 and 700000 and left(jpeg,4)='/9j/' and jpeg !~ '[^a-zA-Z0-9+/=]')
);
alter table public.chat_photos enable row level security;
revoke all on public.chat_photos from anon,public,authenticated;
grant select,insert on public.chat_photos to authenticated;
create policy photo_read on public.chat_photos for select to authenticated using ((select auth.uid()) in (author,viewer));
create policy photo_write on public.chat_photos for insert to authenticated with check (author=(select auth.uid()) and exists(select 1 from public.direct_messages m where m.id=message_id and m.sender_id=author and m.recipient_id=viewer and left(m.body,1)='📷'));
create function public.send_chat_photo(mid uuid,target uuid,caption text,picture text) returns void language plpgsql security invoker set search_path='' as $$
begin
 insert into public.direct_messages(id,sender_id,recipient_id,body) values(mid,auth.uid(),target,caption);
 insert into public.chat_photos(message_id,author,viewer,jpeg) values(mid,auth.uid(),target,picture);
end;$$;
revoke execute on function public.send_chat_photo(uuid,uuid,text,text) from public,anon;
grant execute on function public.send_chat_photo(uuid,uuid,text,text) to authenticated;