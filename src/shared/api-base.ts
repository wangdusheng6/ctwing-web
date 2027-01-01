/**
 * 后端（桥接服务）地址。
 * 只走公网后端：构建时注入 VITE_API_BASE=https://<后端域名>，没注入时用下面这个默认值，
 * 任何情况都不回落到本机 / localhost（本机不跑任何服务）。
 */
const PUBLIC_API = 'https://ctwing-api.onrender.com';

const raw = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

const base = /^https?:\/\//.test(raw) ? raw : PUBLIC_API;

export const API_BASE = base.replace(/\/+$/, '');

export function apiUrl(path: string): string {
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}
