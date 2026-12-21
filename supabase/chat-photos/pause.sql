-- Stop new writes and receipt replays without changing photo/message visibility.
-- Resume only after provisioning a fresh matching database and server key.
begin;
set local lock_timeout = '5s';
delete from private.event_chat_photo_writer where singleton;
commit;
