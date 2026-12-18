# The board's server: the API, the built page and the MCP server for agents.
FROM node:26-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
ENV BOARDCHIEF_DATA=/data/boardchief.db
EXPOSE 4317
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4317/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/server/main.ts", "--host", "0.0.0.0", "--port", "4317"]
