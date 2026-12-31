import type { LonLat } from '../../shared/types/coords';
import { sceneConfig } from '../../config/scene';
import { deviceState } from '../../shared/state/device-state';
import { createCesiumRuntime, type CesiumRuntime } from '../cesium/runtime/viewer';
import { createThreeRuntime, type ThreeRuntime } from '../three/runtime/scene';
import { adoptSharedContext, toThreeRendererParams } from './context/single-context';
import { CameraSync } from './camera/sync';

export { adoptSharedContext, toThreeRendererParams } from './context/single-context';
export type { SharedWebGLContext } from './context/single-context';
export { CameraSync } from './camera/sync';
export {
  cartesianToEcef,
  cartesianToLonLat,
  ecefToCartesian,
  ecefToEnu,
  enuToEcef,
  enuToThree,
  enuVectorToThree,
  lonLatToCartesian,
  threeVectorToEnu,
} from './coords/ecef-enu';

export interface FusionOptions {
  /** Cesium 与 Three 共用的页面容器 */
  container: HTMLElement;
  /** 融合原点（ENU 切平面原点），缺省取场景配置 */
  origin?: LonLat;
}

export interface FusionApp {
  readonly cesium: CesiumRuntime;
  readonly three: ThreeRuntime;
  /** 把 Cesium 相机姿态同步到 Three 相机 */
  readonly cameraSync: CameraSync;
  /** 切换 ENU 原点：多站点共用一个渲染器时使用 */
  setOrigin(origin: LonLat): void;
  start(): void;
  stop(): void;
  resize(): void;
}

/**
 * 组装 Cesium 与 Three 的单上下文融合运行时：
 * 两者共用一张画布、一个 WebGL2 上下文、一份相机姿态，
 * 渲染顺序由这里统一驱动（Cesium 画地球 → 同步相机 → Three 叠加模型）。
 */
export function createFusion(options: FusionOptions): FusionApp {
  const cesium = createCesiumRuntime({ container: options.container });
  const shared = adoptSharedContext(cesium.canvas);
  const three = createThreeRuntime({ renderer: toThreeRendererParams(shared) });
  const cameraSync = new CameraSync(options.origin ?? sceneConfig.origin);

  let running = false;
  let rafId = 0;
  let lastFrame = performance.now();
  let fps = 0;
  let lastFpsSync = 0;
  let observer: ResizeObserver | null = null;
  let renderFailureLogged = false;

  // 某一帧渲染失败（常见于某张贴图或瓦片请求失败）不应该让整个页面停摆：
  // Cesium 默认会弹"渲染已停止"（Viewer 的 showRenderLoopErrors 已关），
  // 而这一帧之后也没人再排下一帧，画面就此冻住——由下面的 frame() 吞掉异常、继续排帧。

  function resize(): void {
    const container = options.container;
    if (container.clientWidth === 0 || container.clientHeight === 0) return;

    // Three 可能写入过内联宽高，先清掉让 Cesium 重新按容器测量
    cesium.canvas.style.removeProperty('width');
    cesium.canvas.style.removeProperty('height');
    cesium.viewer.resize();

    const width = Math.max(1, cesium.canvas.width);
    const height = Math.max(1, cesium.canvas.height);

    // 第三参 false：只改渲染尺寸，不改共享 canvas 的 CSS 尺寸
    three.camera.aspect = width / height;
    three.camera.updateProjectionMatrix();
    three.setSize(width, height, false);
  }

  function frame(now: number): void {
    if (!running) return;

    const dt = now - lastFrame;
    if (dt > 0) fps = fps * 0.9 + (1000 / dt) * 0.1;
    lastFrame = now;

    try {
      cesium.viewer.render();
      cameraSync.syncFromCesium(cesium.viewer.camera, three.camera);
      three.render();
    } catch (error) {
      // 跳过这一帧，下一帧照常开始；只在第一次失败时留一条日志，免得刷屏
      if (!renderFailureLogged) {
        renderFailureLogged = true;
        console.warn('[fusion] 渲染一帧时出错，已跳过这一帧', error);
      }
    }

    if (now - lastFpsSync >= 500) {
      lastFpsSync = now;
      deviceState.patch({ fps });
    }

    rafId = requestAnimationFrame(frame);
  }

  function start(): void {
    if (running) return;
    running = true;
    requestAnimationFrame(() => resize());
    observer = new ResizeObserver(() => resize());
    observer.observe(options.container);
    deviceState.patch({ ready: true, fusionReady: true });
    lastFrame = performance.now();
    rafId = requestAnimationFrame(frame);
  }

  function stop(): void {
    running = false;
    cancelAnimationFrame(rafId);
    observer?.disconnect();
    observer = null;
  }

  return {
    cesium,
    three,
    cameraSync,
    setOrigin(origin: LonLat) {
      cameraSync.setOrigin(origin);
    },
    start,
    stop,
    resize,
  };
}
