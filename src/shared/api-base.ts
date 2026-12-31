/**
 * 后端（桥接服务）地址。
 * - 本地开发：留空，走同源 /api，由 vite proxy 转发到 8787；
 * - 静态托管（GitHub Pages / 其他 CDN）：构建时注入 VITE_API_BASE=https://<后端域名>。
 */
const raw = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export const API_BASE = raw.replace(/\/+$/, '');

export function apiUrl(path: string): string {
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}
