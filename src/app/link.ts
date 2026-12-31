import {
  ArcType,
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Color,
  DistanceDisplayCondition,
  EllipsoidGeodesic,
  Entity,
  LabelStyle,
  NearFarScalar,
  PolylineGlowMaterialProperty,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  VerticalOrigin,
  type Viewer,
} from 'cesium';
import {
  distanceBetween,
  formatDistance,
  SITE_EDGES,
  SITE_KEYS,
  SITES,
  type SiteDefinition,
  type SiteKey,
} from './sites';

/** 连接弧线的采样段数 */
const ARC_SEGMENTS = 160;

const LINK_COLOR = Color.fromCssColorString('#38d0ff');
const LINK_COLOR_WARM = Color.fromCssColorString('#ffb45c');

export type SiteLinkMode = 'site' | 'world';

export interface SiteLinkOptions {
  viewer: Viewer;
  /** 点击地球上的站点锚点时回调 */
  onSelectSite: (key: SiteKey) => void;
}

interface ArcHandle {
  polyline: Entity;
  label: Entity;
}

/**
 * 站点链路网：把地球上所有建筑节点连起来。
 *
 * - 每个站点常驻一个锚点（点 + 文字标签）；
 * - 每条拓扑边（`SITE_EDGES`）是一条发光大圆弧，弧高按两地距离自动缩放；
 * - `world` 模式下额外点亮弧线与其距离标签，点击锚点即跳转到该站点。
 */
export class SiteLink {
  private readonly viewer: Viewer;
  private readonly onSelectSite: (key: SiteKey) => void;
  private readonly anchors = new Map<SiteKey, Entity>();
  /** 反向索引：锚点实体 → 站点 key，点击命中后按对象身份查表，不依赖 properties 取值方式 */
  private readonly anchorByEntity = new Map<Entity, SiteKey>();
  private readonly arcs: ArcHandle[] = [];
  private readonly handler: ScreenSpaceEventHandler;
  /** 屏幕就近命中半径（px）：拾取落空时按投影坐标二维匹配兜底 */
  private readonly pickRadius = 44;

  constructor(options: SiteLinkOptions) {
    this.viewer = options.viewer;
    this.onSelectSite = options.onSelectSite;

    for (const key of SITE_KEYS) {
      const entity = this.createAnchor(SITES[key]);
      this.anchors.set(key, entity);
      this.anchorByEntity.set(entity, key);
    }
    for (const [from, to] of SITE_EDGES) {
      this.arcs.push(this.createArc(from, to));
    }

    this.handler = new ScreenSpaceEventHandler(this.viewer.scene.canvas);
    this.handler.setInputAction(this.handleClick, ScreenSpaceEventType.LEFT_CLICK);

    this.setMode('site');
  }

  /** `site` 模式只留锚点；`world` 模式额外点亮整张链路网 */
  setMode(mode: SiteLinkMode): void {
    const world = mode === 'world';
    for (const arc of this.arcs) {
      arc.polyline.show = world;
      arc.label.show = world;
    }
  }

  /** 相机飞到能同时看见所有站点的位置 */
  focusWorld(): void {
    const points: Cartesian3[] = SITE_KEYS.map((key) => SITES[key].ecef);
    for (const [from, to] of SITE_EDGES) {
      points.push(this.arcPoint(from, to, 0.5));
    }

    // 用包围球确定俯视距离，直接给 flyTo 目标点：不依赖视口尺寸，任何画布大小都成立
    const sphere = BoundingSphere.fromPoints(points);
    const up = Cartesian3.normalize(sphere.center, new Cartesian3());
    const destination = Cartesian3.add(
      sphere.center,
      Cartesian3.multiplyByScalar(up, sphere.radius * 2.3, new Cartesian3()),
      new Cartesian3(),
    );

    this.viewer.camera.flyTo({
      destination,
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
      duration: 1.8,
    });
  }

  dispose(): void {
    this.handler.destroy();
    for (const entity of this.anchors.values()) this.viewer.entities.remove(entity);
    for (const arc of this.arcs) {
      this.viewer.entities.remove(arc.polyline);
      this.viewer.entities.remove(arc.label);
    }
    this.anchors.clear();
    this.arcs.length = 0;
  }

  // ---------- 内部 ----------

  private createAnchor(site: SiteDefinition): Entity {
    const warm = site.key === 'castle';
    return this.viewer.entities.add({
      position: Cartesian3.fromDegrees(
        site.origin.longitude,
        site.origin.latitude,
        site.groundHeight + 60,
      ),
      point: {
        pixelSize: 10,
        color: warm ? LINK_COLOR_WARM : LINK_COLOR,
        outlineColor: Color.WHITE,
        outlineWidth: 2,
        // 不关深度测试：否则地球背面的站点锚点会“穿透”球体画到当前视野里
        // 贴近站点时隐去锚点，避免圆点压在建筑模型上
        distanceDisplayCondition: new DistanceDisplayCondition(3_000, Number.POSITIVE_INFINITY),
      },
      label: {
        text: site.mapLabel,
        font: '600 14px "Microsoft YaHei", "PingFang SC", sans-serif',
        style: LabelStyle.FILL_AND_OUTLINE,
        fillColor: Color.WHITE,
        outlineColor: Color.fromCssColorString('#0a2a3c'),
        outlineWidth: 3,
        showBackground: true,
        backgroundColor: Color.fromCssColorString('rgba(7, 168, 220, 0.82)'),
        backgroundPadding: new Cartesian2(9, 5),
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -14),
        // 贴近站点时淡出，避免标签压在建筑模型上
        translucencyByDistance: new NearFarScalar(30_000, 0, 260_000, 1),
        distanceDisplayCondition: new DistanceDisplayCondition(3_000, Number.POSITIVE_INFINITY),
      },
      properties: { siteKey: site.key },
    });
  }

  private createArc(from: SiteKey, to: SiteKey): ArcHandle {
    const positions: Cartesian3[] = [];
    for (let index = 0; index <= ARC_SEGMENTS; index += 1) {
      positions.push(this.arcPoint(from, to, index / ARC_SEGMENTS));
    }

    const polyline = this.viewer.entities.add({
      polyline: {
        positions,
        width: 3,
        arcType: ArcType.NONE,
        material: new PolylineGlowMaterialProperty({
          color: LINK_COLOR.withAlpha(0.92),
          glowPower: 0.22,
          taperPower: 0.45,
        }),
      },
    });

    const midpoint = this.geodesic(from, to).interpolateUsingFraction(0.5, new Cartographic());
    const label = this.viewer.entities.add({
      position: Cartesian3.fromRadians(
        midpoint.longitude,
        midpoint.latitude,
        this.arcLift(from, to) + 40_000,
      ),
      label: {
        text: formatDistance(distanceBetween(from, to)),
        font: '600 12px "Microsoft YaHei", "PingFang SC", sans-serif',
        style: LabelStyle.FILL_AND_OUTLINE,
        fillColor: Color.fromCssColorString('#bdefff'),
        outlineColor: Color.fromCssColorString('#08202e'),
        outlineWidth: 2,
        showBackground: true,
        backgroundColor: Color.fromCssColorString('rgba(5, 32, 48, 0.78)'),
        backgroundPadding: new Cartesian2(8, 4),
        // 保留深度测试：跨越半个地球的弧线标签不该透过球体飘到眼前
      },
    });

    return { polyline, label };
  }

  /** 弧线抬升量随距离缩放：短程几十公里高，跨洲几百公里高 */
  private arcLift(from: SiteKey, to: SiteKey): number {
    return Math.min(520_000, Math.max(4_000, distanceBetween(from, to) * 0.06));
  }

  /** 大圆上 t（0~1）处的点，按正弦抬升形成弧线 */
  private arcPoint(from: SiteKey, to: SiteKey, t: number): Cartesian3 {
    const carto = this.geodesic(from, to).interpolateUsingFraction(t, new Cartographic());
    return Cartesian3.fromRadians(
      carto.longitude,
      carto.latitude,
      Math.sin(Math.PI * t) * this.arcLift(from, to),
    );
  }

  private geodesic(from: SiteKey, to: SiteKey): EllipsoidGeodesic {
    return new EllipsoidGeodesic(
      Cartographic.fromCartesian(SITES[from].ecef),
      Cartographic.fromCartesian(SITES[to].ecef),
    );
  }

  /** 锚点投影到画布的屏幕坐标；被相机剔除或不可见时返回 null */
  private anchorScreen(key: SiteKey): Cartesian2 | null {
    const entity = this.anchors.get(key);
    if (!entity?.position || !entity.isShowing) return null;
    const world = entity.position.getValue(this.viewer.clock.currentTime);
    if (!world) return null;
    const xy = this.viewer.scene.cartesianToCanvasCoordinates(world);
    if (!xy) return null;
    const w = this.viewer.scene.canvas.clientWidth;
    const h = this.viewer.scene.canvas.clientHeight;
    if (xy.x < 0 || xy.x > w || xy.y < 0 || xy.y > h) return null;
    return xy;
  }

  /** 拾取落空时的兜底：在屏幕上找离点击点最近的可见锚点 */
  private nearestAnchor(pos: Cartesian2): SiteKey | undefined {
    let bestKey: SiteKey | undefined;
    let bestDist = this.pickRadius;
    for (const key of SITE_KEYS) {
      const xy = this.anchorScreen(key);
      if (!xy) continue;
      const d = Math.hypot(xy.x - pos.x, xy.y - pos.y);
      if (d < bestDist) {
        bestDist = d;
        bestKey = key;
      }
    }
    return bestKey;
  }

  private readonly handleClick = (movement: { position: Cartesian2 }): void => {
    const pos = movement.position;
    const picked = this.viewer.scene.pick(pos) as { id?: unknown } | undefined;
    const entity = picked?.id;
    let key: SiteKey | undefined =
      entity instanceof Entity ? this.anchorByEntity.get(entity) : undefined;
    // 标准拾取未命中（共享上下文下拾取帧缓冲可能不可靠）时，按屏幕就近匹配兜底
    if (!key) key = this.nearestAnchor(pos);
    if (key) this.onSelectSite(key);
  };
}
