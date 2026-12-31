# ctwing-web

wanlon-castle 三维数字孪生站点的**前端**（CesiumJS + Three.js，Vite 构建，纯静态）。后端是独立仓库 `ctwing-api`，跑在 Render 上。

- 线上地址：https://ctwing.wanlonduducat.site （GitHub Pages）
- 后端接口：构建时用环境变量 `VITE_API_BASE` 指向 Render 服务

## 本地开发

```bash
npm install
npm run dev            # http://127.0.0.1:5173，/api 转发到 8787
```

后端要单独起（另开一个终端，在 `ctwing-api` 仓库里）：

```bash
node server/ctwing-bridge.mjs        # 默认 8787
# 后端在别的地址时：DEV_BRIDGE_TARGET=https://xxx.onrender.com npm run dev
```

## 构建

```bash
npm run build          # 产物在 dist/
```

- 同源部署（后端与页面同域）：不用设 `VITE_API_BASE`。
- 前后端分离（Pages + Render）：`VITE_API_BASE=https://<后端域名> npm run build`。
  GitHub Actions 里读的是仓库变量 `vars.API_BASE`，在 Settings → Variables 里配一次即可。

## 部署

推 `main` 触发 `.github/workflows/deploy.yml`：`npm ci` → `npm run build` → 发布 `dist/` 到 Pages。
`public/CNAME` 已写死 `ctwing.wanlonduducat.site`，DNS 侧加一条 CNAME 指到 `wangdusheng6.github.io`。
