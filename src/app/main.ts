import { bootstrap } from './bootstrap';
import 'cesium/Build/Cesium/Widgets/widgets.css';

if (import.meta.env.DEV) {
  // 开发期把运行时报错写进 DOM，方便在隔离世界外读取（控制台日志拿不到时用）
  const push = (text: string): void => {
    const holder = document.body.getAttribute('data-runtime-errors');
    const list = holder ? (JSON.parse(holder) as string[]) : [];
    list.push(text.slice(0, 400));
    document.body.setAttribute('data-runtime-errors', JSON.stringify(list.slice(-8)));
  };
  window.addEventListener('error', (event) => push(`error: ${event.message} @${event.filename}:${event.lineno}`));
  window.addEventListener('unhandledrejection', (event) => push(`rejection: ${String(event.reason)}`));
}

try {
  bootstrap();
} catch (error) {
  const status = document.getElementById('status');
  if (status) {
    status.textContent = `初始化失败：${error instanceof Error ? error.message : String(error)}`;
  }
  console.error(error);
}
