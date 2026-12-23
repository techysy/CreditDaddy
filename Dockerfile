# syntax=docker/dockerfile:1.7
#
# CreditDaddy 容器镜像：零外部依赖的 Node 守护进程 + Web 面板。
# 运行时只需要 Node（>= 22.5，node:sqlite 能力），不装任何 npm 依赖。
#
# 构建：docker build -t creditdaddy .
# 运行：docker run -d --name creditdaddy -p 47860:47860 \
#         -v creditdaddy-data:/data -e CREDITDADDY_PASSWORD='<强口令>' \
#         ghcr.io/techysy/creditdaddy:latest

ARG NODE_IMAGE=node:22-alpine

# ── 构建阶段：只负责生成 build.json 构建身份（与其它发布产物同源） ──
FROM ${NODE_IMAGE} AS builder
WORKDIR /src
# 构建身份输入：CI 传 GITHUB_SHA / GITHUB_REF_NAME（tag 触发时 channel=release）；
# 本地 docker build 不传则 gen-build-info 走 git 兜底（镜像上下文里没有 .git → 空 commit）
ARG GITHUB_SHA=""
ARG GITHUB_REF_NAME=""
ENV GITHUB_SHA=${GITHUB_SHA} \
    GITHUB_REF_NAME=${GITHUB_REF_NAME}
COPY package.json ./
COPY scripts/gen-build-info.js ./scripts/gen-build-info.js
RUN node scripts/gen-build-info.js /out/build.json

# ── 运行阶段：只带运行必需的源码，不含测试 / 桌面壳 / 文档 ──
FROM ${NODE_IMAGE} AS runner
WORKDIR /app

LABEL org.opencontainers.image.title="CreditDaddy" \
      org.opencontainers.image.description="多账号管理与每日积分自动签到（本地守护进程 + Web 面板）" \
      org.opencontainers.image.source="https://github.com/techysy/CreditDaddy" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

ENV NODE_ENV=production \
    CREDITDADDY_HOME=/data \
    PORT=47860

# 运行期清单与 stage-bundle 的 entries 同源（bin + src + package.json + announcements.json + README.md）
COPY package.json README.md LICENSE DISCLOSURE announcements.json ./
COPY bin ./bin
COPY src ./src
COPY --from=builder /out/build.json ./build.json

# 数据目录（accounts / state / settings / logs / qoder-umid 都落在这里）
RUN mkdir -p /data && chown -R node:node /data /app

USER node

EXPOSE 47860
VOLUME ["/data"]

# 健康检查：/api/status 返回 200 即就绪（镜像里没有 curl，用 node 原生 fetch）
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||47860)+'/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node", "bin/creditdaddy.js"]
CMD ["daemon", "--host", "0.0.0.0", "--port", "47860"]
