import { defineConfig } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';

const cesiumSource = 'node_modules/cesium/Build/Cesium';
const cesiumBaseUrl = 'cesium';

/** 本地桥接（后端仓库 ctwing-api）：dev 时 /api 同源转发过去 */
const DEV_BRIDGE_TARGET = process.env.DEV_BRIDGE_TARGET || 'http://127.0.0.1:8787';

export default defineConfig({
  define: {
    CESIUM_BASE_URL: JSON.stringify(`/${cesiumBaseUrl}/`),
  },
  plugins: [
    viteStaticCopy({
      targets: [
        { src: `${cesiumSource}/Workers`, dest: cesiumBaseUrl },
        { src: `${cesiumSource}/Assets`, dest: cesiumBaseUrl },
        { src: `${cesiumSource}/ThirdParty`, dest: cesiumBaseUrl },
        { src: `${cesiumSource}/Widgets`, dest: cesiumBaseUrl },
      ],
    }),
  ],
  server: {
    host: '0.0.0.0',
    // 本地开发把 /api 转给后端仓库起的桥接（node server/ctwing-bridge.mjs，8787）
    proxy: {
      '/api': {
        target: DEV_BRIDGE_TARGET,
        changeOrigin: true,
      },
    },
  },
});
