# The board's server: the API, the built page and the MCP server for agents.
FROM node:26-slim
WORKDIR /app
# A font for the text in pictures the server draws (the demo's screen mock-ups).
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
ENV BOARDCHIEF_DATA=/data/boardchief.db
# Fontconfig keeps its cache where the board's user may write.
ENV XDG_CACHE_HOME=/tmp
EXPOSE 4317
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4317/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/server/main.ts", "--host", "0.0.0.0", "--port", "4317"]
