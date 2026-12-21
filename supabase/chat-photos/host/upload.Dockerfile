FROM denoland/deno:2.9.9
USER root
ENV DENO_DIR=/opt/cache DENO_NO_UPDATE_CHECK=1 DENO_NO_PROMPT=1
WORKDIR /srv/service
COPY --chown=10002:10002 chat-photos/ ./chat-photos/
COPY --chown=10002:10002 drafts/ ./drafts/
RUN mkdir -p /opt/cache && chown 10002:10002 /opt/cache
USER 10002:10002
RUN deno cache --no-config --no-lock chat-photos/serve-container.mjs drafts/event-attachment-upload/photo-validation-worker.mjs drafts/event-attachment-upload/photo-jpeg-validation.mjs
ENTRYPOINT ["deno","run","--no-config","--cached-only","--no-lock","--no-prompt","--allow-read=chat-photos/release.json,drafts/event-attachment-upload,/run/secrets/signing_key","--allow-env=ZAZIMO_CHAT_RELEASE_PROJECT,ZAZIMO_CHAT_RELEASE_ORIGIN","--allow-net=127.0.0.1:8000,@PROJECT@.supabase.co:443","chat-photos/serve-container.mjs"]
