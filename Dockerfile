# 위원회 온라인 서면결의 시스템
FROM node:20-alpine
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 DATA_DIR=/app/data TZ=Asia/Seoul
WORKDIR /app
RUN apk add --no-cache tzdata
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY store ./store
COPY public ./public
COPY scripts ./scripts
RUN mkdir -p /app/data /app/seed && chown -R node:node /app/data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:8080/api/health > /dev/null || exit 1
CMD ["node", "server.js"]
