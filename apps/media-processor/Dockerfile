FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg webp && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY container/ ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
