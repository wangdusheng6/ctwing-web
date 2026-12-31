import type { WebGLRendererParameters } from 'three';

/** Cesium 与 Three 共享的单一 WebGL2 上下文 */
export interface SharedWebGLContext {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
}

/**
 * 采用 Cesium 已创建的画布与 WebGL2 上下文，
 * 让 Three 在同一画布、同一上下文上渲染，实现真正的单上下文融合。
 */
export function adoptSharedContext(canvas: HTMLCanvasElement): SharedWebGLContext {
  const gl = canvas.getContext('webgl2');
  if (!gl) {
    throw new Error('[fusion] 无法取得 Cesium 的 WebGL2 上下文');
  }
  return { canvas, gl };
}

/** 将共享上下文适配为 Three 渲染器参数 */
export function toThreeRendererParams(shared: SharedWebGLContext): WebGLRendererParameters {
  return {
    canvas: shared.canvas,
    context: shared.gl,
  };
}
