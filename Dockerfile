FROM node:24-bookworm-slim AS workspace
WORKDIR /workspace
RUN npm install --global pnpm@12.3.4
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/clear-ledger-view/package.json apps/clear-ledger-view/package.json
COPY apps/clear-ledger-server/package.json apps/clear-ledger-server/package.json
COPY apps/clear-ledger-demo/package.json apps/clear-ledger-demo/package.json
RUN pnpm install --frozen-lockfile

FROM workspace AS server
COPY apps/clear-ledger-server apps/clear-ledger-server
RUN pnpm --filter clear-ledger-server build
WORKDIR /workspace/apps/clear-ledger-server
CMD ["node", "dist/main.js"]

FROM workspace AS view-build
COPY apps/clear-ledger-view apps/clear-ledger-view
RUN pnpm --filter clear-ledger-view build

FROM nginx:alpine AS view
COPY infra/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=view-build /workspace/apps/clear-ledger-view/dist /usr/share/nginx/html

FROM workspace AS demo
COPY apps/clear-ledger-demo apps/clear-ledger-demo
RUN pnpm --filter clear-ledger-demo build
WORKDIR /workspace/apps/clear-ledger-demo
CMD ["pnpm", "start", "--", "--host", "0.0.0.0"]
