# One image for every role. PROCESS_ROLE (api, worker or all) is set when a container starts.
# Files enter the build only if .dockerignore allows them.

FROM node:26-bookworm-slim AS manifests
WORKDIR /app
# Copied before the source code, so that a code change does not install every package again.
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

FROM manifests AS build
# No package needs its install script. argon2 contains ready-made files for Linux.
RUN npm ci --ignore-scripts
COPY apps/api apps/api
COPY apps/web apps/web
RUN npm run build

FROM manifests AS production-deps
RUN npm ci --omit=dev --ignore-scripts

FROM node:26-bookworm-slim
WORKDIR /app
# Makes the app refuse the public JWT_SECRET placeholder.
ENV NODE_ENV=production
# The whole folder, because npm can also place packages in apps/api/node_modules.
COPY --from=production-deps /app ./
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
# The files belong to root, so the app can read but not change them.
USER node
EXPOSE 3000
# node directly, not through npm, so that it receives SIGTERM.
CMD ["node", "apps/api/dist/main.js"]
