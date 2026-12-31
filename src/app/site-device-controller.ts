import {
  BoundingSphere,
  Cartesian3,
  HeadingPitchRange,
  Math as CesiumMath,
} from 'cesium';
import {
  Box3,
  BoxGeometry,
  BufferGeometry,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  Raycaster,
  Vector2,
  Vector3,
  type Object3D,
} from 'three';
import type { FusionApp } from '../domains/fusion';
import {
  formatMetric,
  getDeviceTypeInfo,
  metricLabel,
  summarizeDevice,
} from '../domains/iot/device-types';
import { MockTelemetrySource } from '../domains/iot/mock-telemetry';
import type { DevicePowerStore } from '../domains/iot/device-power';
import type { DevicePoint, TelemetryEvent, TfDevice } from '../domains/iot/types';
import { deviceSite, type DeviceStore, type DeviceStoreSnapshot } from '../domains/iot/device-store';
import { DeviceMarkers } from '../domains/three/iot/device-markers';
import { FloorLift, FLOOR_LIFT } from '../domains/three/floor-lift';
import { confirmAction, openDeviceForm, toast } from './device-dialog';
import { HOME_STUDIO_NAME } from './castle-home';
import { byId, setText } from '../shared/dom';
import { SITES, offsetLonLat, type SiteDeviceFloor, type SiteKey } from './sites';
import type { LonLat } from '../shared/types/coords';

export interface SiteDeviceOptions {
  site: SiteKey;
  fusion: FusionApp;
  store: DeviceStore;
  power: DevicePowerStore;
  /** 站点模型根节点：设备层平台与点位都挂在这下面，跟着站点一起被摆放 */
  root: Object3D;
  floor: SiteDeviceFloor;
}

interface ListEntry {
  root: HTMLLIElement;
  value: HTMLElement;
  toggle: HTMLButtonElement;
}

/** 设备层里的一块可放设备的楼板 / 房间地面 */
interface PlateArea {
  mesh: Mesh;
  outline: LineSegments | LineLoop;
  /** 板面标高（站点局部 +y） */
  y: number;
  center: Vector3;
  width: number;
  depth: number;
  thickness: number;
  label: string;
  /** 房间里真实存在的楼板：进视角时整块染成发光的浅蓝 */
  glow: boolean;
  /** 是否画蓝色边线（小房间里不画，免得横穿家具） */
  outlineOn: boolean;
  /** 光面正常显示时的不透明度；收起时改成 0，仍可被射线拾取 */
  baseOpacity: number;
}

/** 自动实测楼板的厚度：够厚才能看出是一层楼板 */
const PLATE_THICKNESS = 0.8;
/** 楼里现成房间的楼板厚度：房间里本来就有地面，只铺薄薄一层当落点面，设备不悬空 */
const ROOM_PLATE_THICKNESS = 0.04;
/** 房间落点面比房间地面高一点点，免得完全埋进模型地板里、只露几条边线 */
const ROOM_PLATE_LIFT = 0.01;
/** 各站点设备层实际板面高度，交给侧栏展示真实值（不是配置里的估算值） */
const measuredHeights = new Map<SiteKey, number>();
/** 各站点设备层实测平面尺寸（按这一层真实截面量的外包尺寸） */
const measuredFootprints = new Map<SiteKey, { width: number; depth: number }>();

/** 塔楼掀盖：切口取设备层板面之上这么高（这一层的净高），上半截从这里整段抬起 */
const TOWER_CUT_CLEARANCE = 3.6;

export function measuredFloorHeight(site: SiteKey): number | null {
  return measuredHeights.get(site) ?? null;
}

export function measuredFloorFootprint(site: SiteKey): { width: number; depth: number } | null {
  return measuredFootprints.get(site) ?? null;
}

/**
 * 通用站点设备层控制器。
 *
 * 通服大厦有模型自带的 11 楼楼板；其余站点（城堡 / 上海 / 广州 / 香港）没有室内楼板，
 * 就在楼体内部配置的楼层标高上铺一层楼板当设备层（不是屋顶、也不悬空）：
 * 可以在这层上点选新增、按住拖动、删除，增删同样同步到 CTWing，
 * 点位落到服务端清单的 positions 里。
 */
export class SiteDeviceController {
  readonly site: SiteKey;
  private readonly fusion: FusionApp;
  private readonly store: DeviceStore;
  private readonly power: DevicePowerStore;
  private readonly root: Object3D;
  private readonly floor: SiteDeviceFloor;
  private readonly markers: DeviceMarkers;
  /** 设备层的房间楼板（城堡是两个房间，塔楼是一块实测楼板） */
  private readonly plates: PlateArea[] = [];
  private readonly raycaster = new Raycaster();
  private readonly feed: MockTelemetrySource;
  private readonly unsubscribePower: () => void;
  private readonly unsubscribeStore: () => void;
  private readonly canvas: HTMLCanvasElement;
  private readonly deviceById = new Map<string, TfDevice>();
  private readonly events = new Map<string, TelemetryEvent>();
  private readonly listEntries = new Map<string, ListEntry>();

  private readonly plateCenter: Vector3;
  private readonly plateY: number;
  private readonly plateSize: number;
  private readonly shellMeshes: Mesh[] = [];
  private shellOutline: LineSegments | null = null;
  /** 塔楼掀盖：切割 / 抬升 / 上下同淡整套动作（和通服大厦 11 楼共用同一个实现） */
  private lift: FloorLift | null = null;
  /** 楼体外壳在模型局部坐标里的顶面高度，设备层机位按它算距离 */
  private shellTopY = 0;
  private devices: TfDevice[] = [];
  private visible = false;
  private platesShown = false;
  /** 侧栏那块「设备位置」面板是不是当前站点在写（面板元素全站共用） */
  private shownInSidebar = false;
  private selectedId: string | null = null;
  private placing = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private pointerDownId: number | null = null;
  private drag: { id: string; pointerId: number; moved: boolean; point: DevicePoint | null } | null = null;

  constructor(options: SiteDeviceOptions) {
    this.site = options.site;
    this.fusion = options.fusion;
    this.store = options.store;
    this.power = options.power;
    this.root = options.root;
    this.floor = options.floor;
    this.canvas = options.fusion.cesium.canvas;

    this.devices = this.store.list(options.site);
    for (const device of this.devices) this.deviceById.set(device.id, device);

    // 设备层是楼里的一层（不是屋顶）：铺在配置的楼层标高处。
    // 这些楼是空心壳，直接看不进楼里，所以进这个视角时把楼体外壳调成半透明（位置形状不变，
    // 退出时原样还原），这样这层楼板与设备点位就落在楼体内部，看得见、点得到。
    this.root.updateMatrixWorld(true);
    const shellBox = new Box3().setFromObject(this.root);
    shellBox.translate(this.root.position.clone().negate());
    this.root.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      // 娃娃屋（home-studio）是房间里要看清的东西，不跟着外壳一起变透
      for (let node: Object3D | null = object; node; node = node.parent) {
        if (node.name === HOME_STUDIO_NAME) return;
      }
      // 楼体才切开 / 变淡；城堡的山体、林地、道路这些底座保持原样，不然整座山都会变透。
      // 判据是「这块网格够得着设备层板面以上」：塔身这种从地面一直到楼顶的整块网格中心很低，
      // 按中心高度筛会把它漏掉，结果只切到塔顶那几块，主体一点没动。
      const box = new Box3().setFromObject(mesh);
      box.translate(this.root.position.clone().negate());
      if (box.max.y >= this.floor.height) this.shellMeshes.push(mesh);
    });
    this.shellTopY = shellBox.max.y;

    const rooms = this.floor.rooms;
    if (rooms && rooms.length) {
      // 楼里现成的房间：每个房间铺一块楼板，尺寸就是房间净空
      for (const room of rooms) {
        this.addPlate(
          room.label,
          new Vector3(room.center[0], room.floor + ROOM_PLATE_LIFT, room.center[1]),
          room.width,
          room.depth,
          ROOM_PLATE_THICKNESS,
          !room.pickOnly,
          !room.pickOnly,
        );
      }
      const biggest = rooms.reduce((a, b) => (a.width * a.depth >= b.width * b.depth ? a : b));
      this.plateCenter = new Vector3(biggest.center[0], 0, biggest.center[1]);
      this.plateY = biggest.floor;
      this.plateSize = Math.max(biggest.width, biggest.depth);
    } else {
      // 塔楼（东方明珠 / 广州塔 / 中银）：按这一层的真实平面轮廓铺楼板，
      // 圆形、椭圆、三角都能贴合，不再套一块方板
      const outline = this.measureOutline(this.floor.height, shellBox);
      this.plateCenter = outline.center.clone();
      this.plateY = this.floor.height;
      this.plateSize = Math.max(outline.width, outline.depth);
      this.addPolygonPlate(
        this.floor.label,
        new Vector3(outline.center.x, this.plateY, outline.center.z),
        outline.points,
        PLATE_THICKNESS,
      );
    }
    this.writeFloorReadout();

    // 楼体轮廓线：设备层视角下代替实体楼，交代这层在哪栋楼、哪个高度
    const shellSize = new Vector3();
    shellBox.getSize(shellSize);
    const shellGeometry = new EdgesGeometry(
      new BoxGeometry(shellSize.x * 1.02, shellSize.y, shellSize.z * 1.02),
    );
    this.shellOutline = new LineSegments(
      shellGeometry,
      new LineBasicMaterial({ color: 0x8fd8f5, transparent: true, opacity: 0.28, depthWrite: false }),
    );
    this.shellOutline.position.set(
      (shellBox.min.x + shellBox.max.x) / 2,
      (shellBox.min.y + shellBox.max.y) / 2,
      (shellBox.min.z + shellBox.max.z) / 2,
    );
    this.shellOutline.visible = false;
    this.root.add(this.shellOutline);

    this.markers = new DeviceMarkers(this.devices);
    // 房间尺度小：点位跟着缩，光环不糊满整间屋
    if (this.floor.rooms?.length) this.markers.setScale(0.55);
    this.markers.setVisible(false);
    this.root.add(this.markers.root);
    void this.markers.loadModels(import.meta.env.BASE_URL);

    this.feed = new MockTelemetrySource(this.devices, this.power);
    this.feed.start((event) => this.onTelemetry(event));
    for (const device of this.devices) this.markers.setPower(device.id, this.power.isOn(device.id));

    this.unsubscribePower = this.power.subscribe((deviceId) => this.onPowerChange(deviceId));
    this.unsubscribeStore = this.store.subscribe((snapshot) => this.applySnapshot(snapshot));

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    byId('siteDeviceAdd')?.addEventListener('click', this.onAddClick);
    byId('siteDeviceReconnect')?.addEventListener('click', this.onReconnectClick);
    byId('devicePanelClose')?.addEventListener('click', this.onPanelClose);
    byId('devicePanelPower')?.addEventListener('click', this.onPanelPower);
    byId('devicePanelDelete')?.addEventListener('click', this.onPanelDelete);
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /**
   * 铺一块房间楼板：半透明板面 + 亮色边线，设备点位就落在这块板面上。
   */
  private addPlate(
    label: string,
    center: Vector3,
    width: number,
    depth: number,
    thickness = PLATE_THICKNESS,
    glow = true,
    outlineOn = true,
  ): void {
    const geometry = new BoxGeometry(width, thickness, depth);
    const mesh = new Mesh(
      geometry,
      new MeshStandardMaterial({
        color: 0x9fdcf1,
        emissive: 0x0a6280,
        // 房间地面按通服大厦 11 楼那样染成发光的浅蓝；不描边的那块只留很淡的光面
        emissiveIntensity: glow ? 0.75 : 0.45,
        transparent: true,
        opacity: glow ? (outlineOn ? 0.42 : 0.22) : 0,
        metalness: 0.12,
        roughness: 0.35,
        depthWrite: false,
      }),
    );
    mesh.name = `deviceFloor:${this.site}:${label}`;
    mesh.renderOrder = 9;
    mesh.position.copy(center);

    const outline = new LineSegments(
      new EdgesGeometry(geometry, 25),
      new LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.95,
        // 房间里的边线老老实实被家具挡着，不然会横穿屋里的东西
        depthTest: !glow,
      }),
    );
    outline.renderOrder = 10;
    outline.position.copy(center);

    mesh.visible = false;
    outline.visible = false;
    this.root.add(mesh, outline);
    this.plates.push({
      mesh,
      outline,
      y: center.y,
      center: center.clone(),
      width,
      depth,
      thickness,
      label,
      glow,
      outlineOn,
      baseOpacity: (mesh.material as MeshStandardMaterial).opacity,
    });
  }

  /**
  /**
   * 量出这一层的实际平面轮廓：直接拿楼体几何在「这一层高度」切一刀，
   * 收集被切到的三角面与水平面的交点、取凸包，就是这一层的真实平面形状。
   * 东方明珠是圆筒 + 球、广州塔是斜交格的椭圆、中银是三角柱：
   * 射线扫描会打空或打到隔壁体块，量出来是歪的一块；切截面得到的就是几何本来的轮廓。
   */
  private measureOutline(levelY: number, box: Box3): {
    center: Vector3;
    points: Vector2[];
    width: number;
    depth: number;
  } {
    const fallbackSize = Math.min(this.floor.size, 20);
    const fallbackCenter = new Vector3((box.min.x + box.max.x) / 2, 0, (box.min.z + box.max.z) / 2);
    const segments = 72;
    const fallback = () => ({
      center: fallbackCenter,
      points: this.regularPolygon(fallbackSize / 2, segments),
      width: fallbackSize,
      depth: fallbackSize,
    });
    if (!this.shellMeshes.length) return fallback();

    this.root.updateWorldMatrix(true, true);
    // 这一层在本地坐标里的标高，换成世界高度（裁剪面 / 三角面交点都按世界算）
    const levelWorld = this.root.localToWorld(new Vector3(0, levelY, 0)).y;
    const cut: Vector2[] = [];
    const a = new Vector3();
    const b = new Vector3();
    const c = new Vector3();
    const edge = (from: Vector3, to: Vector3) => {
      const dy = to.y - from.y;
      if (Math.abs(dy) < 1e-6) return;
      const t = (levelWorld - from.y) / dy;
      if (t < 0 || t > 1) return;
      cut.push(new Vector2(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t));
    };
    for (const mesh of this.shellMeshes) {
      const geometry = mesh.geometry;
      const position = geometry.getAttribute('position');
      if (!position) continue;
      const matrix = mesh.matrixWorld;
      const index = geometry.getIndex();
      const triangles = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
      for (let t = 0; t < triangles; t += 1) {
        const i0 = index ? index.getX(t * 3) : t * 3;
        const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(position, i0).applyMatrix4(matrix);
        b.fromBufferAttribute(position, i1).applyMatrix4(matrix);
        c.fromBufferAttribute(position, i2).applyMatrix4(matrix);
        // 三角形整体在切口上方或下方，切不到
        const da = a.y - levelWorld;
        const db = b.y - levelWorld;
        const dc = c.y - levelWorld;
        if ((da > 0 && db > 0 && dc > 0) || (da < 0 && db < 0 && dc < 0)) continue;
        edge(a, b);
        edge(b, c);
        edge(c, a);
      }
    }

    const hull = this.convexHull(cut);
    if (import.meta.env.DEV) {
      const stat = {
        site: this.site,
        points: cut.length,
        hull: hull.length,
        level: levelY,
      };
      const holder = document.body.getAttribute('data-floor-probe');
      const map = holder ? (JSON.parse(holder) as Record<string, unknown>) : {};
      map[this.site] = stat;
      document.body.setAttribute('data-floor-probe', JSON.stringify(map));
    }
    if (hull.length < 3) return fallback();

    // 凸包是世界的（x, z），转回楼体本地坐标再用来铺楼板
    const local: Vector2[] = hull.map((point) => {
      const world = this.root.worldToLocal(new Vector3(point.x, levelWorld, point.y));
      return new Vector2(world.x, world.z);
    });
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const point of local) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.y);
      maxZ = Math.max(maxZ, point.y);
    }
    const width = maxX - minX;
    const depth = maxZ - minZ;
    if (width < 4 || depth < 4) return fallback();

    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    // 轮廓向内收 0.15 m，楼板不外露在幕墙外面
    const inset = 0.15;
    const points = local.map((point) => {
      const dx = point.x - cx;
      const dz = point.y - cz;
      const len = Math.hypot(dx, dz) || 1;
      const shrink = Math.max(0, len - inset) / len;
      return new Vector2(dx * shrink, dz * shrink);
    });
    return { center: new Vector3(cx, 0, cz), points, width, depth };
  }

  /** 平面点集凸包（单调链），用来把切截面得到的散点收成一条闭合轮廓 */
  private convexHull(points: Vector2[]): Vector2[] {
    if (points.length < 3) return [];
    const sorted = points
      .slice()
      .sort((p, q) => (p.x === q.x ? p.y - q.y : p.x - q.x));
    const cross = (o: Vector2, p: Vector2, q: Vector2) =>
      (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
    const lower: Vector2[] = [];
    for (const point of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
        lower.pop();
      }
      lower.push(point);
    }
    const upper: Vector2[] = [];
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const point = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) {
        upper.pop();
      }
      upper.push(point);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  /** 圆形轮廓（量不出来时的兜底） */
  private regularPolygon(radius: number, segments: number): Vector2[] {
    const points: Vector2[] = [];
    for (let i = 0; i < segments; i += 1) {
      const angle = (i / segments) * Math.PI * 2;
      points.push(new Vector2(Math.cos(angle) * radius, Math.sin(angle) * radius));
    }
    return points;
  }

  /**
   * 按实测平面轮廓铺一层楼板 + 沿轮廓的发光边线：塔楼这层就是"贴着外墙的一整层地面"。
   */
  private addPolygonPlate(
    label: string,
    center: Vector3,
    points: Vector2[],
    thickness: number,
    glow = true,
    outlineOn = true,
  ): void {
    const positions: number[] = [];
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      positions.push(0, 0, 0, a.x, 0, a.y, b.x, 0, b.y);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();

    const mesh = new Mesh(
      geometry,
      new MeshStandardMaterial({
        color: 0x9fdcf1,
        emissive: 0x0a6280,
        emissiveIntensity: glow ? 0.6 : 0.4,
        transparent: true,
        opacity: glow ? 0.24 : 0,
        metalness: 0.1,
        roughness: 0.4,
        depthWrite: false,
        // 塔楼外壳变半透明后，从下往上看也得看得见这层
        side: DoubleSide,
      }),
    );
    mesh.name = `deviceFloor:${this.site}:${label}`;
    mesh.renderOrder = 9;
    mesh.position.copy(center);

    const outlineGeometry = new BufferGeometry().setFromPoints(
      points.map((p) => new Vector3(p.x, 0, p.y)),
    );
    const outline = new LineLoop(
      outlineGeometry,
      new LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }),
    );
    outline.renderOrder = 10;
    outline.position.copy(center);
    outline.position.y += 0.01;

    mesh.visible = false;
    outline.visible = false;
    this.root.add(mesh, outline);
    this.plates.push({
      mesh,
      outline,
      y: center.y,
      center: center.clone(),
      width: Math.max(...points.map((p) => Math.abs(p.x))) * 2,
      depth: Math.max(...points.map((p) => Math.abs(p.y))) * 2,
      thickness,
      label,
      glow,
      outlineOn,
      baseOpacity: (mesh.material as MeshStandardMaterial).opacity,
    });
  }

  /**
   * 设备区域显示 / 隐藏。
   * showPlates=false 时只显示设备点位、不铺发光地面（客厅这种贴脸内景用得上）。
   */
  setVisible(visible: boolean, showPlates = true): void {
    const plates = visible && showPlates;
    if (this.visible === visible && this.platesShown === plates) return;
    this.visible = visible;
    this.platesShown = plates;
    for (const plate of this.plates) {
      // 楼板始终参与射线拾取，收起时只是把不透明度降到 0
      plate.mesh.visible = visible;
      (plate.mesh.material as MeshStandardMaterial).opacity = this.platesShown ? plate.baseOpacity : 0;
      plate.outline.visible = this.platesShown && plate.outlineOn;
    }
    this.markers.setVisible(visible);
    // 城堡这类站点：内景视角本来就把楼体虚化了（CastleGhostController 管），这里别再动外壳材质
    if (!this.floor.rooms?.length) {
      // 塔楼：进设备层就把上半截抬起来、上下一起压淡，退出时落回实心
      // （和通服大厦 11 楼同一套动作、同一份实现，不再另做「整圈压到 0.18」的抄近路做法）
      this.setTowerLift(visible ? 1 : 0);
    }
    if (!visible) {
      this.cancelPlacement();
      this.endDrag();
      this.hidePanel();
    } else {
      this.buildList();
      this.updateBadge();
      this.writeFloorReadout();
    }
  }

  /**
   * 塔楼掀盖：和设备层视角同一套动作——在设备层板面之上（这一层吊顶位置）把楼体切开，
   * 上半截上浮、上下两截一起压淡，中间的设备层平面保持完整。
   *
   * 这里是直接复用通服大厦 11 楼那份实现（`FloorLift`），只换切口高度：
   * 楼体是通用低模网格、没有楼层节点，切法只能是裁剪面。
   * 城堡有现成房间，走自己的内景虚化，不进这里。
   */
  private buildTowerLift(): void {
    if (this.lift || this.floor.rooms?.length || this.shellMeshes.length === 0) return;

    this.root.updateMatrixWorld(true);
    // 切口高度要换成世界坐标：裁剪面按世界空间算
    const cutY = this.root.localToWorld(
      new Vector3(this.plateCenter.x, this.plateY + TOWER_CUT_CLEARANCE, this.plateCenter.z),
    ).y;
    this.lift = new FloorLift({
      meshes: this.shellMeshes,
      cutY,
      enableClipping: () => {
        this.fusion.three.renderer.localClippingEnabled = true;
      },
    });
    if (import.meta.env.DEV) {
      document.body.dataset.lift = `${this.site} shells=${this.shellMeshes.length} cutY=${cutY.toFixed(1)} top=${this.shellTopY.toFixed(1)} plate=${this.plateY.toFixed(1)}`;
    }
  }

  /** 1 = 抬起并压淡（设备层视角），0 = 落回、恢复实心 */
  private setTowerLift(target: 0 | 1): void {
    this.buildTowerLift();
    this.lift?.set(target);
  }

  private stepTowerLift(time: number): void {
    this.lift?.update(time);
    if (import.meta.env.DEV && this.lift) {
      document.body.dataset.liftProgress = `${this.site} ${this.lift.progress.toFixed(2)}`;
    }
  }
  /**
   * 设备层取景的注视点与构图参数。
   * focusCamera 用它飞过去，方向键 / Shift+滚轮绕行也用它当旋转轴——
   * 两处必须同源，否则一按键相机就按别的机位重新摆位（会直接飞出楼）。
   * height 是站点局部 +y（相对地面）。
   */
  orbitAnchor(): { lonLat: LonLat; height: number; range: number; heading: number; pitch: number } {
    const def = SITES[this.site];
    // 房间里直接借用该站点现成的内景机位（城堡=娃娃屋全景），跟平常看这间屋的视角一致
    const preset = this.floor.rooms?.length ? def.views.secondary?.preset : undefined;
    const [east, north] = preset?.targetOffset ?? [0, 0];
    const lonLat = east || north ? offsetLonLat(def.origin, east, north) : def.origin;
    // 塔楼：站在设备层板面高度、机位退到能看见整栋楼的远处（近看只能看到楼体内部）
    // 俯角不大于 18°，否则从高空压下来，切口和抬起的那半截都看不到
    // 距离要把「抬起来以后的上半截」也框进来，否则上半截抬到画面外面就看不见掀盖了
    const aboveFloor = Math.max(0, this.shellTopY - this.plateY) + FLOOR_LIFT.distance;
    return {
      lonLat,
      height: preset ? preset.height : this.plateY,
      range: preset ? preset.range : Math.max(this.plateSize * 2.1, aboveFloor * 1.6),
      heading: preset ? preset.heading : this.floor.heading,
      pitch: preset ? preset.pitch : Math.max(this.floor.pitch, -18),
    };
  }

  /** 相机飞进设备所在的房间（塔楼是飞到楼板斜上方） */
  focusCamera(): void {
    const def = SITES[this.site];
    const anchor = this.orbitAnchor();
    const target = Cartesian3.fromDegrees(
      anchor.lonLat.longitude,
      anchor.lonLat.latitude,
      def.groundHeight + anchor.height,
    );
    this.fusion.cesium.viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 10), {
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(anchor.heading),
        CesiumMath.toRadians(anchor.pitch),
        anchor.range,
      ),
      duration: 1.2,
    });
  }

  update(time: number): void {
    this.markers.update(time);
    this.stepTowerLift(time);
  }

  /** 侧栏里的设备层高度按实际测量值显示 */
  private writeFloorReadout(): void {
    measuredHeights.set(this.site, this.plateY);
    const biggest = this.plates.reduce(
      (a, b) => (a.width * a.depth >= b.width * b.depth ? a : b),
      this.plates[0],
    );
    if (biggest) {
      measuredFootprints.set(this.site, {
        width: Math.round(biggest.width * 10) / 10,
        depth: Math.round(biggest.depth * 10) / 10,
      });
    }
    if (import.meta.env.DEV) {
      const dbg = (window as unknown as Record<string, unknown>);
      const box = (dbg.__deviceFloors ?? {}) as Record<string, string>;
      box[this.site] = `y=${this.plateY.toFixed(1)} size=${this.plateSize.toFixed(1)} @(${this.plateCenter.x.toFixed(1)},${this.plateCenter.z.toFixed(1)})`;
      dbg.__deviceFloors = box;
    }
    const el = byId('siteDeviceFloorHeight');
    // 这个元素是所有站点共用的：只有当前站点（侧栏归它写 / 正显示设备层）才能改它，
    // 否则最后创建的那个站点会把别人的标高盖掉
    if (el && (this.shownInSidebar || this.visible)) el.textContent = `${this.plateY.toFixed(0)} m`;
  }

  /** Esc：先退出落点模式，再关详情 */
  closePanel(): boolean {
    if (this.placing) {
      this.cancelPlacement();
      return true;
    }
    if (this.selectedId === null) return false;
    this.clearSelection();
    return true;
  }

  dispose(): void {
    this.lift?.set(0);
    this.cancelPlacement();
    this.endDrag();
    this.feed.stop();
    this.unsubscribePower();
    this.unsubscribeStore();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    byId('siteDeviceAdd')?.removeEventListener('click', this.onAddClick);
    byId('siteDeviceReconnect')?.removeEventListener('click', this.onReconnectClick);
    byId('devicePanelClose')?.removeEventListener('click', this.onPanelClose);
    byId('devicePanelPower')?.removeEventListener('click', this.onPanelPower);
    byId('devicePanelDelete')?.removeEventListener('click', this.onPanelDelete);
  }

  // ---------- 清单 / 详情 ----------

  private buildList(): void {
    const listEl = byId('siteDeviceList');
    // 侧栏这块面板在非设备视角也要列清单（城堡设备就在房间里），此时点位不显示但清单照列
    if (!listEl || !(this.visible || this.shownInSidebar)) return;
    listEl.replaceChildren();
    this.listEntries.clear();

    for (const device of this.devices) {
      const info = getDeviceTypeInfo(device.type);
      const item = document.createElement('li');
      item.className = 'device-item';
      item.dataset.id = device.id;
      item.tabIndex = 0;

      const dot = document.createElement('span');
      dot.className = 'device-item__dot';
      dot.style.setProperty('--dot', info.color);

      const body = document.createElement('span');
      body.className = 'device-item__body';
      const name = document.createElement('span');
      name.className = 'device-item__name';
      name.textContent = device.name;
      const meta = document.createElement('span');
      meta.className = 'device-item__meta';
      const platformTag = device.platform?.state === 'synced' ? ' · CTWing' : '';
      meta.textContent = `${info.label} | ${device.floor}${platformTag}`;
      body.append(name, meta);

      const value = document.createElement('span');
      value.className = 'device-item__value';
      value.textContent = '—';

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'switch';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-checked', this.power.isOn(device.id) ? 'true' : 'false');
      toggle.setAttribute('aria-label', `开关 ${device.name}`);
      toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        this.power.toggle(device.id);
      });

      item.append(dot, body, value, toggle);
      const onClick = (): void => this.selectDevice(device.id);
      item.addEventListener('click', onClick);
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      });

      listEl.append(item);
      this.listEntries.set(device.id, { root: item, value, toggle });
    }
    setText(byId('siteDeviceCount'), String(this.devices.length));
  }

  private selectDevice(id: string): void {
    const device = this.deviceById.get(id);
    if (!device || !this.visible) return;
    this.selectedId = id;
    this.markers.setSelected(id);
    for (const [deviceId, entry] of this.listEntries) {
      entry.root.classList.toggle('is-selected', deviceId === id);
    }
    this.renderPanel(device, this.events.get(id));
    this.flyToDevice(device);
  }

  private renderPanel(device: TfDevice, event: TelemetryEvent | undefined): void {
    const panel = byId('devicePanel');
    if (!panel || !this.visible) return;
    panel.hidden = false;

    const info = getDeviceTypeInfo(device.type);
    setText(byId('devicePanelType'), info.label);
    setText(byId('devicePanelName'), device.name);
    setText(byId('devicePanelMeta'), `${SITES[this.site].mapLabel} | ${device.floor} | ID ${device.id}`);

    const dot = byId('devicePanelDot');
    if (dot) dot.style.background = info.color;

    const onlineEl = byId('devicePanelOnline');
    if (onlineEl) {
      onlineEl.textContent = event ? (event.online ? '在线' : '离线') : '等待数据';
      onlineEl.classList.toggle('is-online', Boolean(event?.online));
    }

    const platformEl = byId('devicePanelPlatform');
    if (platformEl) {
      const platform = device.platform;
      if (platform?.state === 'synced') {
        const rules = platform.rules ?? [];
        const okRules = rules.filter((rule) => rule.state === 'synced').length;
        const ruleText = rules.length ? ` · 规则 ${okRules}/${rules.length}` : '';
        platformEl.textContent = `CTWing 产品 ${platform.productId ?? '-'} · ${platform.deviceId ?? platform.deviceSn ?? '已登记'}${ruleText}`;
        platformEl.dataset.state = rules.some((rule) => rule.state === 'failed') ? 'error' : 'ok';
      } else if (platform?.state === 'failed') {
        platformEl.textContent = `平台同步失败：${platform.message ?? '未知错误'}`;
        platformEl.dataset.state = 'error';
      } else {
        platformEl.textContent = this.store.status.bridge ? '未同步到平台' : '仅本地（未连接平台）';
        platformEl.dataset.state = 'idle';
      }
    }

    const deleteBtn = byId<HTMLButtonElement>('devicePanelDelete');
    if (deleteBtn) {
      deleteBtn.hidden = false;
      deleteBtn.textContent = '删除设备';
    }

    setText(byId('devicePanelPos'), `x ${device.three.x.toFixed(1)} · z ${device.three.z.toFixed(1)}`);
    const hint = byId<HTMLElement>('devicePanelPosHint');
    if (hint) hint.textContent = '按住设备拖动可挪位置';

    const powerBtn = byId<HTMLButtonElement>('devicePanelPower');
    const powerOn = this.power.isOn(device.id);
    if (powerBtn) powerBtn.setAttribute('aria-checked', powerOn ? 'true' : 'false');
    const powerState = byId('devicePanelPowerState');
    setText(powerState, powerOn ? '开启' : '关闭');
    powerState?.classList.toggle('is-off', !powerOn);

    const metricsEl = byId('deviceMetrics');
    if (!metricsEl) return;
    metricsEl.replaceChildren();
    if (event) {
      for (const [key, value] of Object.entries(event.metrics)) {
        const row = document.createElement('div');
        row.className = 'metric-row';
        const label = document.createElement('dt');
        label.textContent = metricLabel(key);
        const valueEl = document.createElement('dd');
        valueEl.textContent = formatMetric(key, value);
        row.append(label, valueEl);
        metricsEl.append(row);
      }
    } else {
      const row = document.createElement('div');
      row.className = 'metric-row';
      const label = document.createElement('dt');
      label.textContent = '数据';
      const valueEl = document.createElement('dd');
      valueEl.textContent = '等待上报…';
      row.append(label, valueEl);
      metricsEl.append(row);
    }
  }

  private hidePanel(): void {
    const panel = byId('devicePanel');
    if (panel) panel.hidden = true;
  }

  private clearSelection(): void {
    this.selectedId = null;
    this.markers.setSelected(null);
    for (const entry of this.listEntries.values()) entry.root.classList.remove('is-selected');
    this.hidePanel();
  }

  private updateBadge(): void {
    const badge = byId<HTMLElement>('siteDeviceBadge');
    if (!badge) return;
    const wrap = byId<HTMLElement>('siteDeviceReconnect');
    const status = this.store.status;
    let text: string;
    let state: string;
    if (!status.bridge) {
      text = 'CTWing 未连接 · 仅本地';
      state = 'offline';
    } else if (!status.configured) {
      text = 'CTWing 未配置凭据';
      state = 'warn';
    } else {
      const pid = status.products?.[this.site] || status.productId;
      text = `CTWing 已连接 · 产品 ${pid || '—'}`;
      state = 'ok';
    }
    badge.textContent = text;
    if (wrap) wrap.dataset.state = state;
  }

  // ---------- 状态同步 ----------

  private applySnapshot(snapshot: DeviceStoreSnapshot): void {
    const mine = snapshot.devices.filter((device) => deviceSite(device) === this.site);
    const removed = this.selectedId !== null && !mine.some((device) => device.id === this.selectedId);
    const previous = new Set(this.deviceById.keys());
    this.devices = mine;
    this.deviceById.clear();
    for (const device of mine) this.deviceById.set(device.id, device);
    for (const id of previous) {
      if (this.deviceById.has(id)) continue;
      this.events.delete(id);
      this.power.forget(id);
    }

    this.markers.sync(mine);
    this.power.register(mine);
    this.feed.setDevices(mine);
    for (const device of mine) this.markers.setPower(device.id, this.power.isOn(device.id));

    if (removed) this.clearSelection();
    // 侧栏的设备块在「非设备视角」也要显示数量（城堡设备就在房间里，主视角不该写 0 台），
    // 所以清单和数字跟着清单走，只有三维点位/详情面板才受视角开关控制
    if (this.shownInSidebar) {
      this.buildList();
      this.updateBadge();
    }
    if (this.visible && this.selectedId) {
      const device = this.deviceById.get(this.selectedId);
      if (device) this.renderPanel(device, this.events.get(device.id));
    }
  }

  /**
   * 侧栏这块面板当前是不是本站点的：切站点时由 bootstrap 调用。
   * 面板 / 数量 / 楼板尺寸三个元素是所有站点共用的，必须只由当前站点写，
   * 否则后创建的站点会把数字盖成 0。
   */
  setSidebarOwner(owner: boolean): void {
    this.shownInSidebar = owner;
    if (!owner) return;
    this.buildList();
    this.updateBadge();
    this.writeFloorReadout();
  }

  private onPowerChange(deviceId: string | null): void {
    const ids = deviceId ? [deviceId] : [...this.deviceById.keys()];
    for (const id of ids) {
      if (!this.deviceById.has(id)) continue;
      const on = this.power.isOn(id);
      this.markers.setPower(id, on);
      const entry = this.listEntries.get(id);
      if (!entry) continue;
      entry.toggle.setAttribute('aria-checked', on ? 'true' : 'false');
      entry.root.classList.toggle('is-powered-off', !on);
    }
    this.feed.refresh();
  }

  private onTelemetry(event: TelemetryEvent): void {
    this.events.set(event.deviceId, event);
    const device = this.deviceById.get(event.deviceId);
    if (!device || !this.visible) return;
    const entry = this.listEntries.get(event.deviceId);
    if (entry) {
      entry.value.textContent = summarizeDevice(device, event);
      entry.root.classList.toggle('is-offline', !event.online);
    }
    if (this.selectedId === event.deviceId) this.renderPanel(device, event);
  }

  // ---------- 新增 / 删除 ----------

  private readonly onAddClick = (): void => {
    if (!this.visible) return;
    const app = byId('app');
    if (app?.classList.contains('sidebar-open')) {
      app.classList.remove('sidebar-open');
      byId('btnSidebar')?.setAttribute('aria-expanded', 'false');
    }
    this.placing = true;
    this.canvas.style.cursor = 'crosshair';
    const hint = byId<HTMLElement>('placeHint');
    if (hint) {
      const where = this.floor.rooms?.length
        ? this.floor.rooms.map((room) => room.label).join(' / ')
        : this.floor.label;
      hint.textContent = `在「${where}」里点一个落点，新建的设备会自动同步到 CTWing`;
      hint.hidden = false;
    }
  };

  private cancelPlacement(): void {
    if (!this.placing) return;
    this.placing = false;
    this.canvas.style.cursor = '';
    const hint = byId<HTMLElement>('placeHint');
    if (hint) hint.hidden = true;
  }

  private readonly onReconnectClick = async (): Promise<void> => {
    toast('正在重新连接 CTWing 桥接服务…', 'warn');
    const status = await this.store.reconnect();
    this.updateBadge();
    if (!status.bridge) toast('桥接服务未运行：npm run bridge', 'error');
    else if (!status.configured) toast('桥接已连接，但还没配 AppKey / ProductID', 'warn');
    else toast(`已连接 CTWing（产品 ${status.productId}）`, 'ok');
  };

  private openAddForm(point: DevicePoint): void {
    const platformReady = this.store.status.bridge && this.store.status.configured;
    openDeviceForm({
      point,
      platformConfigured: platformReady,
      onSubmit: (values) => this.createDevice(values, point),
    });
  }

  private async createDevice(
    values: { name: string; type: string; deviceSn: string },
    point: DevicePoint,
  ): Promise<void> {
    const stamp = Date.now().toString(36);
    const id = `${this.site}_${values.type}_${stamp}`;
    const sn = values.deviceSn?.trim();
    const deviceSn = sn && sn.length ? sn : `${this.floor.code}-${stamp.toUpperCase()}`;
    const device: TfDevice = {
      id,
      name: values.name,
      type: values.type,
      floor: this.floor.label,
      site: this.site,
      productKey: '',
      deviceName: deviceSn,
      three: { x: point.x, y: point.y, z: point.z },
      blender: { x: point.x, y: -point.z, z: point.y },
      source: 'manual',
      createdAt: Date.now(),
    };

    const sync = this.store.status.bridge && this.store.status.configured;
    const result = await this.store.add(device, sync);

    if (result.platform?.state === 'synced') {
      toast(`已新增「${values.name}」，并同步到 CTWing`, 'ok');
    } else if (result.platform?.state === 'failed') {
      toast(`已新增「${values.name}」，平台同步失败：${result.platform.message ?? '未知错误'}`, 'error');
    } else if (!result.persisted) {
      toast(`已新增「${values.name}」（仅本地，未连接平台）`, 'warn');
    } else {
      toast(`已新增「${values.name}」`, 'ok');
    }

    this.selectDevice(result.device.id);
  }

  private readonly onPanelClose = (): void => {
    if (this.visible) this.clearSelection();
  };

  private readonly onPanelPower = (): void => {
    if (this.visible && this.selectedId) this.power.toggle(this.selectedId);
  };

  private readonly onPanelDelete = async (): Promise<void> => {
    if (!this.visible) return;
    const id = this.selectedId;
    if (!id) return;
    const device = this.deviceById.get(id);
    if (!device) return;

    const platformDeviceId = device.platform?.deviceId;
    const detail = platformDeviceId
      ? 'CTWing 平台上的同名设备也会一起删除。'
      : '设备会从清单与场景里移除。';
    const ok = await confirmAction({
      title: '删除设备',
      message: `确定删除「${device.name}」吗？${detail}`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;

    const result = await this.store.remove(id);
    if (!result.ok) {
      toast(`删除失败：${result.error ?? '未知错误'}`, 'error');
      return;
    }
    if (result.platform?.state === 'failed') {
      toast(`已移除「${device.name}」，但平台删除失败：${result.platform.message ?? '未知错误'}`, 'warn');
    } else {
      toast(`已删除「${device.name}」`, 'ok');
    }
  };

  // ---------- 三维拾取 / 拖动 ----------

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.visible) return;
    this.pointerDownX = event.clientX;
    this.pointerDownY = event.clientY;
    this.pointerDownId = event.pointerId;
    if (event.button !== 0 || this.placing) return;

    const id = this.pickMarker(event.clientX, event.clientY);
    if (!id) return;
    this.drag = { id, pointerId: event.pointerId, moved: false, point: null };
    this.fusion.cesium.viewer.scene.screenSpaceCameraController.enableInputs = false;
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // 指针已失效时忽略
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.visible) return;
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) {
      if (this.drag || this.placing) return;
      this.canvas.style.cursor = this.pickMarker(event.clientX, event.clientY) ? 'grab' : '';
      return;
    }

    if (!drag.moved) {
      const dx = event.clientX - this.pointerDownX;
      const dy = event.clientY - this.pointerDownY;
      if (dx * dx + dy * dy <= 36) return;
      drag.moved = true;
      this.canvas.style.cursor = 'grabbing';
    }

    const hit = this.pickPlatePoint(event.clientX, event.clientY);
    if (!hit) return;
    // 只改平面位置：保留设备原有高度
    const point: DevicePoint = { ...hit, y: this.deviceById.get(drag.id)?.three.y ?? hit.y };
    drag.point = point;
    this.markers.setPosition(drag.id, point);
  };

  private readonly onPointerCancel = (): void => {
    this.endDrag();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (!this.visible || this.pointerDownId !== event.pointerId) return;

    const drag = this.drag;
    if (drag) {
      this.drag = null;
      if (drag.moved) {
        this.pointerDownId = null;
        this.releaseInput();
        const point = drag.point;
        if (point) void this.commitMove(drag.id, point);
        else toast('没落在设备层上，位置未改变', 'warn');
        return;
      }
      this.releaseInput();
    }

    this.pointerDownId = null;
    const dx = event.clientX - this.pointerDownX;
    const dy = event.clientY - this.pointerDownY;
    if (dx * dx + dy * dy > 36) return;

    if (this.placing) {
      const point = this.pickPlatePoint(event.clientX, event.clientY);
      if (!point) {
        toast('这里没有设备层，点到平台面上再试一次', 'warn');
        return;
      }
      this.cancelPlacement();
      this.openAddForm(point);
      return;
    }

    const id = this.pickMarker(event.clientX, event.clientY);
    if (id) this.selectDevice(id);
  };

  private endDrag(): void {
    if (!this.drag) return;
    this.drag = null;
    this.pointerDownId = null;
    this.releaseInput();
  }

  private releaseInput(): void {
    this.fusion.cesium.viewer.scene.screenSpaceCameraController.enableInputs = true;
    this.canvas.style.cursor = '';
  }

  private async commitMove(id: string, point: DevicePoint): Promise<void> {
    const name = this.deviceById.get(id)?.name ?? '设备';
    const result = await this.store.move(id, point);
    if (!result.ok) {
      toast(`「${name}」位置保存失败：${result.error ?? '未知错误'}`, 'error');
      return;
    }
    const coords = `x ${point.x.toFixed(1)} · z ${point.z.toFixed(1)}`;
    toast(
      result.persisted ? `已移动「${name}」→ ${coords}` : `已移动「${name}」→ ${coords}（仅本地）`,
      result.persisted ? 'ok' : 'warn',
    );
  }

  private ndc(clientX: number, clientY: number): Vector2 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  /** 屏幕坐标 → 设备层上的点位（站点局部坐标） */
  private pickPlatePoint(clientX: number, clientY: number): DevicePoint | null {
    const point = this.ndc(clientX, clientY);
    if (!point) return null;
    this.raycaster.setFromCamera(point, this.fusion.three.camera);
    const hits = this.raycaster.intersectObjects(
      this.plates.map((plate) => plate.mesh),
      false,
    );
    if (!hits.length) return null;
    const hit = hits[0];
    const plate = this.plates.find((item) => item.mesh === hit.object) ?? this.plates[0];

    this.root.updateWorldMatrix(true, true);
    const local = this.root.worldToLocal(hit.point.clone());
    // 点位略高于板面，标记不会被楼板自身挡掉
    return { x: local.x, y: plate.y + plate.thickness / 2 + 0.1, z: local.z };
  }

  private pickMarker(clientX: number, clientY: number): string | null {
    const point = this.ndc(clientX, clientY);
    if (!point) return null;
    return this.markers.pick(this.raycaster, point, this.fusion.three.camera);
  }

  private flyToDevice(device: TfDevice): void {
    const marker = this.markers.getMarker(device.id);
    if (!marker) return;
    marker.updateWorldMatrix(true, false);
    const world: Vector3 = marker.getWorldPosition(new Vector3());
    const def = SITES[this.site];
    const target = Cartesian3.fromDegrees(
      def.origin.longitude,
      def.origin.latitude,
      def.groundHeight + world.y,
    );
    this.fusion.cesium.viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 8), {
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(this.floor.heading),
        CesiumMath.toRadians(-34),
        Math.max(30, this.plateSize * 1.05),
      ),
      duration: 1.1,
    });
  }
}




