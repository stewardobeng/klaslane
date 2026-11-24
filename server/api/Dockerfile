FROM node:22-alpine AS recording-template
WORKDIR /template
COPY recording-template/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY recording-template/index.html recording-template/recording.css recording-template/recording.js ./
RUN cp node_modules/livekit-client/dist/livekit-client.umd.js ./

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1

RUN apt-get update && apt-get install -y --no-install-recommends curl ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY --from=recording-template /template/index.html /template/recording.css /template/recording.js /template/livekit-client.umd.js ./app/recording_template/

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/api/v1/healthz || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
