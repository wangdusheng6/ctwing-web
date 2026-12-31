import { Cartesian3 } from 'cesium';
import { Box3, Sphere, type Object3D } from 'three';
import { ecefToEnu, type FusionApp } from '../domains/fusion';
import { SITES, type SiteKey } from './sites';

/**
 * 站点模型在共享 Three 场景中的摆放。
 *
 * Three 场景只有一个原点，等于"当前站点"的 ENU 原点；
 * 其余站点的模型按真实 ECEF 差值换算成 ENU 偏移后放到同一场景里，
 * 因此两个建筑始终趴在同一个 Cesium 地球上，切换站点只移动原点与相机。
 */
export class SitePlacement {
  private readonly roots = new Map<SiteKey, Object3D>();
  private active: SiteKey;

  constructor(
    private readonly fusion: FusionApp,
    initialSite: SiteKey,
  ) {
    this.active = initialSite;
  }

  get activeSite(): SiteKey {
    return this.active;
  }

  /** 把某个站点的模型根节点纳入管理（调用后立即重摆一次） */
  attach(key: SiteKey, root: Object3D): void {
    this.roots.set(key, root);
    this.reposition();
  }

  /** 切换当前站点：移动 ENU 原点，并把所有模型重新摆到正确位置 */
  setActive(key: SiteKey): void {
    this.active = key;
    this.fusion.setOrigin(SITES[key].origin);
    this.reposition();
  }

  /** 按当前原点重算每个站点的 ENU 偏移 */
  reposition(): void {
    const current = SITES[this.active];
    for (const [key, root] of this.roots) {
      const site = SITES[key];
      const enu = ecefToEnu(current.ecef, site.ecef, new Cartesian3());
      const [east, up, south] = site.modelOffset;
      root.position.set(enu.x + east, enu.z + up, -enu.y + south);
    }
    this.fitShadows();
  }

  /**
   * 阴影相机只覆盖当前站点的模型。
   * 城堡 640 m、通服大厦 1.2 km，尺度差一倍多，用一个固定范围会让小模型吃到粗到失真的阴影贴图。
   */
  private fitShadows(): void {
    const root = this.roots.get(this.active);
    if (!root) return;

    root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(root);
    if (box.isEmpty()) return;
    // 世界包围盒减掉摆放偏移，还原成"模型自身多大"
    box.translate(root.position.clone().negate());
    const radius = box.getBoundingSphere(new Sphere()).radius;
    if (!Number.isFinite(radius) || radius <= 0) return;

    this.fusion.three.setShadowExtent(radius * 1.1);
  }
}
