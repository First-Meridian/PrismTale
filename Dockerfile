# Stage 1: Build PrismTale Web SPA
FROM node:20-slim AS web-builder
WORKDIR /build
RUN corepack enable && corepack prepare pnpm@12.10.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/contract/package.json packages/contract/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile

COPY packages/contract packages/contract
COPY apps/web apps/web
RUN pnpm --filter @app/web build

# Stage 2: Python 3.11 FastAPI Server hosting API + built SPA
FROM python:3.11-slim AS runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    APP_DB=/data/app.db \
    APP_SECRET_FILE=/data/secret \
    APP_STATIC_DIR=/app/static

COPY packages/engine /app/packages/engine
COPY apps/server /app/apps/server
RUN pip install --no-cache-dir -e /app/packages/engine -e /app/apps/server

COPY --from=web-builder /build/apps/web/dist /app/static

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
