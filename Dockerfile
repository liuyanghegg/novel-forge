# NAS 常驻服务 + 浏览器控制台。零原生编译依赖（node:sqlite 内置）。
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json tsconfig.server.json ./
COPY src ./src
COPY server ./server
COPY scripts ./scripts
COPY web ./web
COPY docs ./docs
RUN npm run server:bundle

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV DATA_DIR=/data
ENV PORT=8788
ENV WEB_ROOT=/app/web

COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/server/start-standalone.mjs ./dist-server/start-standalone.mjs
# 控制台是纯静态资源，无构建步骤，直接拷进镜像
COPY --from=build /app/web ./web
COPY --from=build /app/scripts/backup-online.mjs ./scripts/backup-online.mjs
COPY --from=build /app/docs ./docs

VOLUME ["/data"]
EXPOSE 8788

# MODEL_API_KEY 与 DATA_DIR 由环境注入；缺失即退出，不内置 Key
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8788)+'/api/ping').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist-server/start-standalone.mjs"]
