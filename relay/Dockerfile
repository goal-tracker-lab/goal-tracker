# Personal Evolu relay. Build context: this directory.
#   docker build -t goal-tracker-relay .
#   docker run -d --restart unless-stopped -p 4000:4000 -v relay-data:/app/data \
#     -e ALLOWED_OWNER_IDS=<owner id> goal-tracker-relay
# Pin the base image by digest before using it for real (docker buildx imagetools inspect node:24-alpine).
FROM node:24-alpine
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
COPY policy.ts server.ts ./
RUN mkdir -p data && chown node:node data
VOLUME /app/data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:4000/health || exit 1
CMD ["node", "server.ts"]
