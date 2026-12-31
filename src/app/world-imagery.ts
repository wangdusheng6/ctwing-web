import type { ImageryLayer, Viewer } from 'cesium';
import { addImageryLayer, createImageryProvider } from '../domains/cesium';

/**
 * 影像底图固定两层叠放：
 *
 *   上层：远程瓦片（卫星图或街道图二选一，按站点所在区域换供应商）
 *   下层：随包分发的离线 Natural Earth II（全球、本地资源，永远可用）
 *
 * 远程瓦片是"惰性"的——provider 创建不会因为网络不通而失败，瓦片只会永远加载不出来。
 * 所以先垫离线底图，再叠远程层；某条链路连续失败就把它藏掉，直接露出离线底图。
 *
 * 境内站点用高德（卫星 style 6 / 街道 style 8）；高德只覆盖国内，境外站点改用
 * Esri World Imagery（卫星）与 OpenStreetMap（街道），这样城堡一带也有真实影像与路网。
 */

export type BaseLayerKind = 'satellite' | 'street';

export interface ImageryControl {
  setSite(inChina: boolean): void;
  setBase(kind: BaseLayerKind): void;
  /** 夜间系数 0（白天）→ 1（深夜）：把底图与天空一起压暗 */
  setNight(factor: number): void;
}

type Preset = 'amap' | 'amap-street' | 'osm' | 'world-satellite' | 'natural-earth';

const CHINA: Record<BaseLayerKind, Preset> = { satellite: 'amap', street: 'amap-street' };
const WORLD: Record<BaseLayerKind, Preset> = { satellite: 'world-satellite', street: 'osm' };

/** 单张瓦片偶发失败不算数：连续失败到这么多次才判定这条链路不可用 */
const FAILURE_LIMIT = 8;

export function attachWorldImageryFallback(viewer: Viewer): ImageryControl {
  const layers = new Map<Preset, ImageryLayer>();
  const broken = new Set<Preset>();
  const failures = new Map<Preset, number>();
  let base: BaseLayerKind = 'satellite';
  let inChina = true;
  let night = 0;
  let queue: Promise<void> = Promise.resolve();

  const activePreset = (): Preset => (inChina ? CHINA : WORLD)[base];

  function applyNight(): void {
    const f = Math.min(1, Math.max(0, night));
    for (const layer of layers.values()) {
      layer.brightness = 1 - 0.72 * f;
      layer.saturation = 1 - 0.45 * f;
    }
    const sky = viewer.scene.skyAtmosphere;
    if (sky) {
      sky.brightnessShift = -0.85 * f;
      sky.saturationShift = -0.6 * f;
    }
  }

  function apply(): void {
    const active = activePreset();
    for (const [preset, layer] of layers) {
      layer.show = preset === 'natural-earth' || (preset === active && !broken.has(preset));
    }
    // 层序必须显式摆：imageryLayers 里 index 越大越靠上，而图层是按需异步创建的，
    // 谁先建好谁的 index 就小。之前远程层先建好、离线底图后建，结果被离线层整个盖住。
    const offline = layers.get('natural-earth');
    if (offline) viewer.imageryLayers.lowerToBottom(offline);
    const top = layers.get(active);
    if (top && top.show) viewer.imageryLayers.raiseToTop(top);
    applyNight();
  }

  async function ensure(preset: Preset): Promise<void> {
    if (layers.has(preset)) return;
    try {
      const provider = await createImageryProvider(preset);
      provider.errorEvent.addEventListener(() => {
        const count = (failures.get(preset) ?? 0) + 1;
        failures.set(preset, count);
        if (count < FAILURE_LIMIT || broken.has(preset)) return;
        console.warn(`[imagery] ${preset} 瓦片连续加载失败，退回离线底图`);
        broken.add(preset);
        apply();
      });
      layers.set(preset, addImageryLayer(viewer, provider, { show: false }));
      apply();
    } catch (error) {
      console.warn(`[imagery] ${preset} 影像不可用，保留离线底图`, error);
    }
  }

  function sync(): Promise<void> {
    return ensure(activePreset());
  }

  void (async () => {
    try {
      const provider = await createImageryProvider('natural-earth');
      layers.set('natural-earth', addImageryLayer(viewer, provider, { show: true }));
    } catch (error) {
      console.warn('[imagery] 离线底图加载失败', error);
    }
    apply();
    queue = queue.then(sync);
  })();

  return {
    setSite(next: boolean) {
      inChina = next;
      queue = queue.then(sync);
      apply();
    },
    setBase(kind: BaseLayerKind) {
      base = kind;
      queue = queue.then(sync);
      apply();
    },
    setNight(factor: number) {
      night = factor;
      applyNight();
    },
  };
}
