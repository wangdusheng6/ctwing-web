import {
  BoundingSphere,
  Cartesian3,
  HeadingPitchRange,
  Math as CesiumMath,
  type Viewer,
} from 'cesium';
import {
  Box3,
  Color,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  MeshStandardMaterial,
  Raycaster,
  Vector2,
  Vector3,
  type Mesh,
} from 'three';
import { byId, setText } from '../shared/dom';
import { FloorLift } from '../domains/three/floor-lift';
import { tfDistrictConfig, type ViewPreset } from '../config/tf-district';
import { SITES } from './sites';
import { enuToEcef, lonLatToCartesian, type FusionApp } from '../domains/fusion';
import {
  formatMetric,
  getDeviceTypeInfo,
  metricLabel,
  summarizeDevice,
} from '../domains/iot/device-types';
import { MockTelemetrySource } from '../domains/iot/mock-telemetry';
import type { DevicePowerStore } from '../domains/iot/device-power';
import type { DevicePoint, TelemetryEvent, TfDevice } from '../domains/iot/types';
import type { DeviceStore, DeviceStoreSnapshot } from '../domains/iot/device-store';
import { deviceSite } from '../domains/iot/device-store';
import { DeviceMarkers } from '../domains/three/iot/device-markers';
import type { TfDistrictModel } from '../domains/three/tf-district/tf-district-loader';
import type { OfficeFloorAsset } from '../domains/three/tf-district/office-floor-loader';
import { confirmAction, openDeviceForm, toast } from './device-dialog';

export type TfViewMode = 'overview' | 'floor11';

export interface TfSiteOptions {
  fusion: FusionApp;
  model: TfDistrictModel;
  /** 设备清单真源：模型锚点 + 页面新增，增删都要过它 */
  store: DeviceStore;
  /** 全站共享的开关状态：城堡远程面板与这里读写同一份 */
  power: DevicePowerStore;
  /** 视角模式变化（片区全景 / 11 楼）时通知外层刷新工具栏按钮状态 */
  onModeChange?: (mode: TfViewMode) => void;
  /** 当前站点是否是通服大厦：别的站点在用时不要动共享的设备面板 */
  isActive?: () => boolean;
  /** 11F 标准层内景：挂在片区根节点下的一整层办公室 */
  office?: OfficeFloorAsset | null;
}

interface DeviceListEntry {
  root: HTMLLIElement;
  value: HTMLElement;
  toggle: HTMLButtonElement;
}

function toStandardMaterials(mesh: Mesh): MeshStandardMaterial[] {
  const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return list.filter((material): material is MeshStandardMaterial => material instanceof MeshStandardMaterial);
}

/**
 * 进 11 楼视角时上半截塔身上浮、上下两截一起压淡。
 * 具体数值与动作现在统一在 `domains/three/floor-lift.ts` 里，
 * 塔楼（东方明珠 / 广州塔 / 中银大厦）复用同一份实现，参数完全一致。
 */

/**
 * 通服大厦站点控制器：
 * 负责 11 楼材质表现、设备点位、设备清单 / 详情面板、Mock 遥测与设备定位。
 * 模型本身由统一 bootstrap 放进共享的 Three 场景，并通过 setOrigin / 重定位与 Cesium 对齐。
 */
export class TfSiteController {
  private readonly fusion: FusionApp;
  private readonly viewer: Viewer;
  private readonly model: TfDistrictModel;
  private readonly store: DeviceStore;
  private readonly onModeChange?: (mode: TfViewMode) => void;
  private readonly isActive: () => boolean;
  /** 11F 标准层内景（可为 null：加载失败时通服大厦退化成只有两套取景） */
  private readonly office: OfficeFloorAsset | null;
  private readonly originHeight = tfDistrictConfig.origin.height ?? 0;
  /** 定位用：影像坐标系（GCJ-02）原点，必须与模型摆放保持一致 */
  private readonly sceneOrigin = SITES.tf.origin;
  private readonly originEcef = lonLatToCartesian(SITES.tf.origin);
  private readonly markers: DeviceMarkers;
  private readonly raycaster = new Raycaster();
  private readonly feed: MockTelemetrySource;
  private readonly power: DevicePowerStore;
  private readonly unsubscribePower: () => void;
  private readonly unsubscribeStore: () => void;
  private readonly canvas: HTMLCanvasElement;

  private devices: TfDevice[] = [];
  private currentMode: TfViewMode = 'overview';
  private selectedId: string | null = null;
  private placing = false;
  private floorOutline: LineSegments | null = null;
  private floor11Material: MeshStandardMaterial | null = null;
  private floor11Original: {
    color: Color;
    emissive: Color;
    emissiveIntensity: number;
    transparent: boolean;
    opacity: number;
  } | null = null;
  /** 掀盖（爆炸视图）动作：和塔楼共用同一份实现 */
  private lift: FloorLift | null = null;

  private readonly deviceById = new Map<string, TfDevice>();
  private readonly events = new Map<string, TelemetryEvent>();
  private readonly listEntries = new Map<string, DeviceListEntry>();
  private pointerDownX = 0;
  private pointerDownY = 0;
  private pointerDownId: number | null = null;
  /** 拖动设备点位：按下时只在点位命中时才武装，移动超过阈值才真正开始拖 */
  private drag: { id: string; pointerId: number; moved: boolean; point: DevicePoint | null } | null = null;

  constructor(options: TfSiteOptions) {
    this.fusion = options.fusion;
    this.viewer = options.fusion.cesium.viewer;
    this.model = options.model;
    this.store = options.store;
    this.onModeChange = options.onModeChange;
    this.isActive = options.isActive ?? (() => true);
    this.office = options.office ?? null;
    this.power = options.power;

    this.devices = options.store.list('tf');
    for (const device of this.devices) {
      this.deviceById.set(device.id, device);
    }

    this.prepareMaterials(options.model);

    this.markers = new DeviceMarkers(this.devices);
    this.markers.setVisible(false);
    options.model.root.add(this.markers.root);
    void this.markers.loadModels(import.meta.env.BASE_URL);

    this.buildDeviceList();
    this.applyFloorPresentation();
    this.updatePlatformBadge();

    this.feed = new MockTelemetrySource(this.devices, this.power);
    this.feed.start((event) => this.onTelemetry(event));
    this.updateStats();

    for (const device of this.devices) {
      this.markers.setPower(device.id, this.power.isOn(device.id));
    }
    this.unsubscribePower = this.power.subscribe((deviceId) => this.onPowerChange(deviceId));
    // 设备清单变化（新增 / 删除）由 store 广播，控制器只负责把场景和面板对齐
    this.unsubscribeStore = this.store.subscribe((snapshot) => this.applySnapshot(snapshot));

    this.canvas = this.fusion.cesium.canvas;
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    // 兜底：指针在画布外松开也要把相机输入还回去
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    byId('devicePanelClose')?.addEventListener('click', this.onPanelClose);
    byId('devicePanelPower')?.addEventListener('click', this.onPanelPower);
    byId('devicePanelDelete')?.addEventListener('click', this.onPanelDelete);
    byId('deviceAdd')?.addEventListener('click', this.onAddClick);
    byId('placeCancel')?.addEventListener('click', this.onCancelPlacement);
    byId('platformReconnect')?.addEventListener('click', this.onReconnectClick);
  }

  get mode(): TfViewMode {
    return this.currentMode;
  }

  get selected(): string | null {
    return this.selectedId;
  }

  /** 片区全景（会清除选中设备） */
  showOverview(fly: boolean): void {
    this.cancelPlacement();
    this.setMode('overview', fly);
  }

  /** 11 楼视角：立面半透明、隐藏 12/13 楼，露出这一层的内景与设备点位 */
  showFloor(fly: boolean): void {
    this.setMode('floor11', fly);
  }

  /** 选中设备并显示详情；必要时自动切到 11 楼视角 */
  selectDevice(id: string, fly: boolean): void {
    const device = this.deviceById.get(id);
    if (!device) return;
    this.selectedId = id;

    if (this.currentMode !== 'floor11') {
      this.currentMode = 'floor11';
      this.applyFloorPresentation();
      this.setLift(1);
      this.onModeChange?.('floor11');
    }

    this.markers.setSelected(id);
    for (const [deviceId, entry] of this.listEntries) {
      entry.root.classList.toggle('is-selected', deviceId === id);
    }
    this.renderDevicePanel(device, this.events.get(id));
    if (fly) this.flyToDevice(device);
  }

  /** Esc / 快捷键用：先退出放置模式，再关设备详情；返回是否真的处理了什么 */
  closeDevicePanel(): boolean {
    if (this.placing) {
      this.cancelPlacement();
      return true;
    }
    if (this.selectedId === null) return false;
    this.clearSelection();
    return true;
  }

  /** 点位呼吸动画 + 塔身抬升；time 为毫秒 */
  update(time: number): void {
    this.markers.update(time);
    this.stepLift(time);
  }

  dispose(): void {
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
    byId('devicePanelClose')?.removeEventListener('click', this.onPanelClose);
    byId('devicePanelPower')?.removeEventListener('click', this.onPanelPower);
    byId('devicePanelDelete')?.removeEventListener('click', this.onPanelDelete);
    byId('deviceAdd')?.removeEventListener('click', this.onAddClick);
    byId('placeCancel')?.removeEventListener('click', this.onCancelPlacement);
    byId('platformReconnect')?.removeEventListener('click', this.onReconnectClick);
  }

  // ---------- 视角 ----------
  private setMode(next: TfViewMode, fly: boolean): void {
    this.currentMode = next;
    if (next === 'overview') this.clearSelection();
    this.applyFloorPresentation();
    this.setLift(next === 'floor11' ? 1 : 0);
    this.onModeChange?.(next);
    if (fly) {
      if (next === 'floor11' && this.office) this.flyToOffice();
      else this.flyToView(next === 'overview' ? tfDistrictConfig.camera.overview : tfDistrictConfig.camera.floor11);
    }
  }

  private flyToView(preset: ViewPreset): void {
    const target = Cartesian3.fromDegrees(
      this.sceneOrigin.longitude,
      this.sceneOrigin.latitude,
      this.originHeight + preset.height,
    );
    this.viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 10), {
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(preset.heading),
        CesiumMath.toRadians(preset.pitch),
        preset.range,
      ),
      duration: 1.2,
    });
  }

  /**
   * 飞到内景：目标点不是站点原点，而是内景在片区里的实际位置
   * （片区局部坐标 x 东 / y 上 / z 南，换算成站点 ENU 后再转 ECEF）。
   */
  private flyToOffice(): void {
    if (!this.office) return;
    const center = this.office.center;
    // 片区局部坐标是 Three ENU（x 东 / y 上 / z 南），enuToEcef 要的是（东, 北, 上）：
    // 上取 y，北取 -z——直接把 (x, y, -z) 传进去会把「楼层标高」当成北向、把内景当到地下去
    const target = enuToEcef(
      this.originEcef,
      Cartesian3.fromElements(center.x, -center.z, center.y),
    );
    const preset = tfDistrictConfig.camera.office;
    this.viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 12), {
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(preset.heading),
        CesiumMath.toRadians(preset.pitch),
        preset.range,
      ),
      duration: 1.2,
    });
  }

  private flyToDevice(device: TfDevice): void {
    const marker = this.markers.getMarker(device.id);
    if (!marker) return;
    // 标记挂在模型根节点下：取世界坐标（Three ENU，相对当前场景原点），再转 ECEF
    marker.updateWorldMatrix(true, false);
    const world = marker.getWorldPosition(new Vector3());
    const ecef = enuToEcef(this.originEcef, Cartesian3.fromElements(world.x, -world.z, world.y));
    const preset = tfDistrictConfig.camera.device;
    this.viewer.camera.flyToBoundingSphere(new BoundingSphere(ecef, 8), {
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(preset.heading),
        CesiumMath.toRadians(preset.pitch),
        preset.range,
      ),
      duration: 1.1,
    });
  }

  // ---------- 11 楼材质 ----------
  private prepareMaterials(asset: TfDistrictModel): void {
    if (asset.floor11) {
      this.floor11Material = toStandardMaterials(asset.floor11)[0] ?? null;
      if (this.floor11Material) {
        this.floor11Original = {
          color: this.floor11Material.color.clone(),
          emissive: this.floor11Material.emissive.clone(),
          emissiveIntensity: this.floor11Material.emissiveIntensity,
          transparent: this.floor11Material.transparent,
          opacity: this.floor11Material.opacity,
        };
        this.floor11Material.metalness = 0.15;
        this.floor11Material.roughness = 0.4;
      }

      const outline = new LineSegments(
        new EdgesGeometry(asset.floor11.geometry, 25),
        new LineBasicMaterial({
          color: 0x7dd3fc,
          transparent: true,
          opacity: 0.92,
          depthTest: false,
        }),
      );
      outline.name = 'TF11FOutline';
      outline.renderOrder = 10;
      asset.floor11.add(outline);
      this.floorOutline = outline;
    }
  }

  private applyFloorPresentation(): void {
    const inFloorView = this.currentMode === 'floor11';
    if (inFloorView) this.buildLift();

    // 参考楼板只是当年用来定位的一块体块（比核心筒宽、角度还偏），
    // 现在 11 楼这一层由内景模型自己当楼板，这块旧楼板任何时候都不再显示；
    // 它只留着当拖拽/新增设备的射线落点（射线检测不受 visible 影响）。
    if (this.model.floor11) this.model.floor11.visible = false;
    for (const floor of this.model.upperFloors) {
      floor.visible = false;
    }
    // 幕墙在楼层视图里几乎全透明，但仍会投影——不关掉会在地面留一大块纯黑洞
    for (const facade of this.model.facade) {
      facade.castShadow = !inFloorView;
    }
    if (this.floorOutline) this.floorOutline.visible = false;

    // 内景：整层办公室自己就是这一层（旧参考楼板已不再显示）；
    // 只把顶棚藏掉，外墙留着——墙不高，俯看能看进整层平面
    if (this.office) {
      this.office.root.visible = inFloorView;
      if (this.office.ceiling) this.office.ceiling.visible = false;
    }

    // 幕墙材质不再随视角改透明度：11 楼视角靠把上截塔身抬起来让开视线，
    // 玻璃保持原样（切割面在 buildLift() 里一次设好）

    if (this.floor11Material && this.floor11Original) {
      if (inFloorView) {
        // 参考楼板是块 3.9 m 厚、比核心筒还宽的体块：给它打光会让整层糊成一团白，
        // 这里压成深色半透明，只当「这一层的底板」，轮廓线才是重点
        this.floor11Material.color.set(0x2c3a44);
        this.floor11Material.emissive.set(0x0a2b38);
        this.floor11Material.emissiveIntensity = 0.28;
        this.floor11Material.transparent = true;
        this.floor11Material.opacity = 0.45;
      } else {
        this.floor11Material.color.copy(this.floor11Original.color);
        this.floor11Material.emissive.copy(this.floor11Original.emissive);
        this.floor11Material.emissiveIntensity = this.floor11Original.emissiveIntensity;
        this.floor11Material.transparent = this.floor11Original.transparent;
        this.floor11Material.opacity = this.floor11Original.opacity;
      }
      this.floor11Material.needsUpdate = true;
    }

    // 设备点位落在 11F 内景的真实工位上：进 11 楼视角就能看见
    this.markers.setVisible(inFloorView);
  }

  // ---------- 塔身抬升（爆炸视图） ----------

  /**
   * 把主楼幕墙在 11F 吊顶面（12 楼楼板底面）切成两截，而不是贴着 11F 地面切：
   * - 下截留在原地，原件用一张向下的裁剪面切掉上半部分；
   * - 上截是同一份几何体的克隆，用一张向上的裁剪面只留切口以上，
   *   进 11 楼视角时整体上浮 LIFT_DISTANCE。
   *
   * 切口取「12 楼楼板底面」而不是「11F 地面」：贴着地面切，上截是一圈没有底的壳，
   * 从下往上看就是一只扣在地上的盖子；切在吊顶位置，上截自带一整块楼板底，
   * 抬起来才像「上面几层被整体抬走」，留下的 11F 也才是完整的一层。
   *
   * 说明：整个塔身是一个 glTF 网格（TFbuilding），没法按楼层节点分组移动，只能用裁剪面切；
   * 12/13 楼那两块旧楼板只是用来量切口高度的，本身不显示。
   */
  private buildLift(): void {
    if (this.lift || !this.model.floor11 || this.model.facade.length === 0) return;

    this.model.root.updateWorldMatrix(true, true);
    const slabBox = new Box3().setFromObject(this.model.floor11);
    // 12 楼楼板底面 = 11F 吊顶；没有这块旧楼板时退回「楼板顶 + 一层净高」
    let cutY = slabBox.max.y + 2.5;
    if (this.model.upperFloors.length > 0) {
      const upperBox = new Box3();
      for (const upper of this.model.upperFloors) upperBox.expandByObject(upper);
      if (Number.isFinite(upperBox.min.y)) cutY = upperBox.min.y;
    }
    // 切割 + 抬升 + 上下同淡：整套动作由 FloorLift 统一实现，塔楼复用同一份代码
    this.lift = new FloorLift({
      meshes: this.model.facade,
      cutY,
      enableClipping: () => {
        this.fusion.three.renderer.localClippingEnabled = true;
      },
    });
  }

  /** 目标 1 = 抬起来并变淡（11 楼视角），0 = 落回原位、恢复实心 */
  private setLift(target: 0 | 1): void {
    this.buildLift();
    this.lift?.set(target);
  }

  /** 每帧推进抬升 / 变淡动画（time 毫秒，与 markers 同一个时钟） */
  private stepLift(time: number): void {
    this.lift?.update(time);
  }

  // ---------- 新增 / 删除设备 ----------

  /** 侧栏「＋ 新增」：先切到 11 楼，再进入点选落点模式 */
  private readonly onAddClick = (): void => {
    if (this.currentMode !== 'floor11') this.showFloor(true);
    // 窄屏侧栏是抽屉，点完「＋ 新增」要收起来，否则遮罩会吃掉第一次落点点击
    const app = byId('app');
    if (app?.classList.contains('sidebar-open')) {
      app.classList.remove('sidebar-open');
      byId('btnSidebar')?.setAttribute('aria-expanded', 'false');
    }
    this.placing = true;
    this.canvas.style.cursor = 'crosshair';
    const hint = byId<HTMLElement>('placeHint');
    if (hint) hint.hidden = false;
  };

  private readonly onCancelPlacement = (): void => {
    this.cancelPlacement();
  };

  private cancelPlacement(): void {
    if (!this.placing) return;
    this.placing = false;
    this.canvas.style.cursor = '';
    const hint = byId<HTMLElement>('placeHint');
    if (hint) hint.hidden = true;
  }

  /** 点选 11 楼楼板 → 弹出表单 → 存清单（并视配置同步到 CTWing） */
  private pickFloorPoint(clientX: number, clientY: number): DevicePoint | null {
    const floor = this.model.floor11;
    if (!floor) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.fusion.three.camera);
    const hit = this.raycaster.intersectObject(floor, true)[0];
    if (!hit) return null;

    this.model.root.updateWorldMatrix(true, true);
    const local = this.model.root.worldToLocal(hit.point.clone());
    return { x: local.x, y: local.y + 0.05, z: local.z };
  }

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
    const floor = tfDistrictConfig.floors.label;
    const stamp = Date.now().toString(36);
    const id = `${floor.toLowerCase()}_${values.type}_${stamp}`;
    const device: TfDevice = {
      id,
      name: values.name,
      type: values.type,
      floor,
      productKey: '',
      deviceName: values.deviceSn || id,
      // Three：+x 东、+y 上、-z 北；Blender：x / y / z（y 向北，z 向上）
      three: { x: point.x, y: point.y, z: point.z },
      blender: { x: point.x, y: -point.z, z: point.y },
      source: 'manual',
      createdAt: Date.now(),
    };

    // 平台配好就一律同步创建，不再让用户勾选；没配凭据时桥接自己会标 skipped
    const sync = this.store.status.bridge && this.store.status.configured;
    const result = await this.store.add(device, sync);
    this.deviceById.set(result.device.id, result.device);

    if (result.platform?.state === 'synced') {
      toast(`已新增「${values.name}」，并同步到 CTWing`, 'ok');
    } else if (result.platform?.state === 'failed') {
      toast(`已新增「${values.name}」，平台同步失败：${result.platform.message ?? '未知错误'}`, 'error');
    } else if (!result.persisted) {
      toast(`已新增「${values.name}」（仅本地，未连接平台）`, 'warn');
    } else {
      toast(`已新增「${values.name}」`, 'ok');
    }

    this.selectDevice(result.device.id, true);
  }

  private readonly onPanelDelete = async (): Promise<void> => {
    const id = this.selectedId;
    if (!id) return;
    const device = this.deviceById.get(id);
    if (!device) return;

    const platformDeviceId = device.platform?.deviceId;
    const detail = this.store.isBaseDevice(id)
      ? '这是模型锚点里的设备，删除后只是从清单与场景里隐藏，.blend / JSON 源文件不动。'
      : platformDeviceId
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
    this.deviceById.delete(id);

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

  private readonly onReconnectClick = async (): Promise<void> => {
    toast('正在重新连接 CTWing 桥接服务…', 'warn');
    const status = await this.store.reconnect();
    this.updatePlatformBadge();
    if (!status.bridge) toast('桥接服务未运行：npm run bridge', 'error');
    else if (!status.configured) toast('桥接已连接，但还没配 AppKey / ProductID', 'warn');
    else toast(`已连接 CTWing（产品 ${status.productId}）`, 'ok');
  };

  // ---------- 面板 / 列表 ----------
  private renderDevicePanel(device: TfDevice, event: TelemetryEvent | undefined): void {
    const panel = byId('devicePanel');
    if (!panel) return;
    // 设备详情面板是各站点共用的浮层：只有通服大厦在用时才写它
    if (!this.isActive()) return;
    panel.hidden = false;

    const info = getDeviceTypeInfo(device.type);
    setText(byId('devicePanelType'), info.label);
    setText(byId('devicePanelName'), device.name);
    setText(byId('devicePanelMeta'), `${device.floor} | ID ${device.id}`);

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
        platformEl.textContent = `CTWing · ${platform.deviceId ?? platform.deviceSn ?? '已登记'}`;
        platformEl.dataset.state = 'ok';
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
      deleteBtn.textContent = this.store.isBaseDevice(device.id) ? '从场景移除' : '删除设备';
    }

    // 位置：拖动就能改，这里显示当前坐标，松手后自动刷新
    setText(byId('devicePanelPos'), `x ${device.three.x.toFixed(1)} · z ${device.three.z.toFixed(1)}`);
    const hintEl = byId<HTMLElement>('devicePanelPosHint');
    if (hintEl) hintEl.textContent = this.currentMode === 'floor11' ? '按住设备拖动可挪位置' : '切到 11 楼后可拖动';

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

  private clearSelection(): void {
    this.selectedId = null;
    this.markers.setSelected(null);
    for (const entry of this.listEntries.values()) {
      entry.root.classList.remove('is-selected');
    }
    const panel = byId('devicePanel');
    if (panel) panel.hidden = true;
  }

  private buildDeviceList(): void {
    const listEl = byId('deviceList');
    if (!listEl) return;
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

      // 现场开关：点开关不动选中态，点行才进详情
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
      const onClick = (): void => this.selectDevice(device.id, true);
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
    setText(byId('deviceCount'), String(this.devices.length));
  }

  private updatePlatformBadge(): void {
    const badge = byId<HTMLElement>('platformBadge');
    if (!badge) return;
    const wrap = byId<HTMLElement>('platformReconnect');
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
      text = `CTWing 已连接 · 产品 ${status.productId || '—'}`;
      state = 'ok';
    }
    badge.textContent = text;
    if (wrap) wrap.dataset.state = state;
  }

  /** store 广播后对齐：点位、清单、开关、遥测、平台徽标 */
  private applySnapshot(snapshot: DeviceStoreSnapshot): void {
    // 别的站点新增的设备不进这栋楼的清单与指标
    const mine = snapshot.devices.filter((device) => deviceSite(device) === 'tf');
    const deleted = this.selectedId !== null && !mine.some((device) => device.id === this.selectedId);
    const previousIds = new Set(this.deviceById.keys());
    this.devices = mine;
    this.deviceById.clear();
    for (const device of mine) this.deviceById.set(device.id, device);
    // 被删掉的设备：清掉残留遥测与开关记录，别让它们继续算进顶部指标
    for (const id of previousIds) {
      if (this.deviceById.has(id)) continue;
      this.events.delete(id);
      this.power.forget(id);
    }

    this.markers.sync(this.devices);
    this.power.register(this.devices);
    this.feed.setDevices(this.devices);
    for (const device of this.devices) {
      this.markers.setPower(device.id, this.power.isOn(device.id));
    }

    this.buildDeviceList();
    if (deleted) this.clearSelection();
    else if (this.selectedId) {
      const device = this.deviceById.get(this.selectedId);
      if (device) this.renderDevicePanel(device, this.events.get(device.id));
    }
    this.updatePlatformBadge();
    this.updateStats();
  }

  private updateStats(): void {
    const online = this.devices.filter((device) => this.events.get(device.id)?.online).length;
    const temperatures = this.devices
      .filter((device) => device.type === 'temperature_humidity')
      .map((device) => this.events.get(device.id)?.metrics.temperature)
      .filter((value): value is number => typeof value === 'number');
    const powers = this.devices
      .filter((device) => device.type === 'meter')
      .map((device) => this.events.get(device.id)?.metrics.activePower)
      .filter((value): value is number => typeof value === 'number');

    setText(byId('statTotal'), String(this.devices.length));
    setText(byId('statOnline'), `${online}/${this.devices.length}`);
    setText(
      byId('statTemp'),
      temperatures.length
        ? `${(temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length).toFixed(1)} °C`
        : '—',
    );
    setText(
      byId('statPower'),
      powers.length ? `${powers.reduce((sum, value) => sum + value, 0).toFixed(2)} kW` : '—',
    );
  }

  /** 开关一变：点位转灰、清单开关跟随、立刻补一帧遥测让面板同步 */
  private onPowerChange(deviceId: string | null): void {
    const ids = deviceId ? [deviceId] : [...this.deviceById.keys()];
    for (const id of ids) {
      const on = this.power.isOn(id);
      this.markers.setPower(id, on);
      const entry = this.listEntries.get(id);
      if (!entry) continue;
      entry.toggle.setAttribute('aria-checked', on ? 'true' : 'false');
      entry.root.classList.toggle('is-powered-off', !on);
    }
    this.feed.refresh();
    this.updateStats();
  }

  private onTelemetry(event: TelemetryEvent): void {    this.events.set(event.deviceId, event);
    const device = this.deviceById.get(event.deviceId);
    if (!device) return;

    const entry = this.listEntries.get(event.deviceId);
    if (entry) {
      entry.value.textContent = summarizeDevice(device, event);
      entry.root.classList.toggle('is-offline', !event.online);
    }

    this.updateStats();
    if (this.selectedId === event.deviceId) {
      this.renderDevicePanel(device, event);
    }
  }

  // ---------- 三维点位拾取 ----------
  private readonly onPanelClose = (): void => {
    this.clearSelection();
  };

  private readonly onPanelPower = (): void => {
    if (this.selectedId) this.power.toggle(this.selectedId);
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.pointerDownX = event.clientX;
    this.pointerDownY = event.clientY;
    this.pointerDownId = event.pointerId;
    if (event.button !== 0 || this.placing || this.currentMode !== 'floor11') return;

    // 按在设备点位上：先记成“可能拖动”，真正移动超过阈值才改点位，
    // 这样单击选中、双击等原有操作都不受影响。
    // 按下就先关掉 Cesium 相机操作，否则它会在按下那一刻开始环绕，拖动时楼体会跟着转。
    const id = this.pickMarker(event.clientX, event.clientY);
    if (!id) return;
    this.drag = { id, pointerId: event.pointerId, moved: false, point: null };
    this.viewer.scene.screenSpaceCameraController.enableInputs = false;
    // 抓住指针：松手时哪怕手指/鼠标已经移出画布，pointerup 仍然回到这张画布，
    // 不至于漏掉松手事件把相机输入一直锁着
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // 指针已失效时忽略
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) {
      // 悬停在点位上给个抓手光标，暗示可以拖
      if (this.drag || this.placing || this.currentMode !== 'floor11') return;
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

    const hit = this.pickFloorPoint(event.clientX, event.clientY);
    if (!hit) return;
    // 只改平面位置：保留设备原有高度，拖动时不会突兀地上下跳一格
    const point: DevicePoint = {
      ...hit,
      y: this.deviceById.get(drag.id)?.three.y ?? hit.y,
    };
    drag.point = point;
    this.markers.setPosition(drag.id, point);
  };

  private readonly onPointerCancel = (): void => {
    this.endDrag();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.pointerDownId !== event.pointerId) return;

    const drag = this.drag;
    if (drag) {
      this.drag = null;
      if (drag.moved) {
        this.pointerDownId = null;
        this.releaseDragInput();
        const point = drag.point;
        if (point) void this.commitMove(drag.id, point);
        else toast('没落在 11 楼楼面上，位置未改变', 'warn');
        return;
      }
      // 没拖动：把相机操作还回去，按普通点击继续走下面的选中流程
      this.releaseDragInput();
    }

    this.pointerDownId = null;
    const dx = event.clientX - this.pointerDownX;
    const dy = event.clientY - this.pointerDownY;
    if (dx * dx + dy * dy > 36) return;

    // 放置模式优先：点到楼板就开表单，点空处继续等下一次
    if (this.placing) {
      const point = this.pickFloorPoint(event.clientX, event.clientY);
      if (!point) {
        toast('这里没有可放置的楼板，换 11 楼楼面上再点一次', 'warn');
        return;
      }
      this.cancelPlacement();
      this.openAddForm(point);
      return;
    }

    if (this.currentMode !== 'floor11') return;
    const id = this.pickMarker(event.clientX, event.clientY);
    if (id) this.selectDevice(id, false);
  };

  /** 结束未完成的拖动（指针取消 / 组件销毁） */
  private endDrag(): void {
    if (!this.drag) return;
    this.drag = null;
    this.pointerDownId = null;
    this.releaseDragInput();
  }

  private releaseDragInput(): void {
    this.viewer.scene.screenSpaceCameraController.enableInputs = true;
    this.canvas.style.cursor = '';
  }

  /** 松手后落盘：写服务端清单；桥接离线时退回 localStorage 并提示 */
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

  /** 屏幕坐标 → 设备点位 id */
  private pickMarker(clientX: number, clientY: number): string | null {
    if (this.currentMode !== 'floor11') return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    return this.markers.pick(this.raycaster, ndc, this.fusion.three.camera);
  }
}



