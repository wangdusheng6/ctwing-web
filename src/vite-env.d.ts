/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 后端（桥接）服务地址；留空表示同源 /api（本地开发走 vite 代理） */
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
