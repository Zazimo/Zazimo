FROM nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236
COPY --chown=10001:10001 nginx.conf nginx-chat.conf /etc/nginx/
COPY --chown=10001:10001 web/ /srv/web/
USER 10001:10001
ENTRYPOINT ["nginx","-g","daemon off;"]
