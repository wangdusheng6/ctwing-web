# ctwing-web

wanlon-castle 三维数字孪生站点的**前端**（CesiumJS + Three.js，Vite 构建，纯静态）。后端是独立仓库 `ctwing-api`，跑在 Render 上。

- 线上地址：https://ctwing.wanlonduducat.site （GitHub Pages）
- 后端接口：https://ctwing-api.onrender.com （构建时可由 `VITE_API_BASE` 覆盖）

页面直接调公网后端，不在本机跑任何服务，也没有到本机端口的代理或兜底。

## 开发

```bash
npm install
npm run dev            # 起 Vite 预览，接口直接打公网后端
```

## 构建

```bash
npm run build          # 产物在 dist/
```

- 默认后端写死在 `src/shared/api-base.ts`（公网 Render 地址）。
- 需要换后端时：`VITE_API_BASE=https://<后端域名> npm run build`。
  GitHub Actions 里读的是仓库变量 `vars.API_BASE`，在 Settings → Variables 里配一次即可。

## 部署

推 `main` 触发 `.github/workflows/deploy.yml`：`npm ci` → `npm run build` → 发布 `dist/` 到 Pages。
`CNAME` 已写死 `ctwing.wanlonduducat.site`，DNS 侧加一条 CNAME 指到 `wangdusheng6.github.io`。
