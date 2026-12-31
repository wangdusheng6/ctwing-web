import { JulianDate, ScreenSpaceEventType } from 'cesium';
import type { Group, Object3D } from 'three';
import { Box3, Raycaster, Vector3 } from 'three';
import { getCurrentLonLat, lookAtView, orbitAround, panByPixels, zoomBy } from '../domains/cesium';
import { createFusion, type FusionApp } from '../domains/fusion';
import { DeviceStore } from '../domains/iot/device-store';
import { tfDistrictConfig } from '../config/tf-district';
import { loadCastleModel } from '../domains/three';
import { loadCityBuilding } from '../domains/three/city/building-loader';
import { loadTfDistrictModel } from '../domains/three/tf-district/tf-district-loader';
import { loadOfficeFloor } from '../domains/three/tf-district/office-floor-loader';
import { deviceState } from '../shared/state/device-state';
import { isOutOfChina } from '../shared/geo/gcj02';
import { SiteLink } from './link';
import { SitePlacement } from './placement';
import { Shortcuts } from './shortcuts';
import {
  distanceBetween,
  formatDistance,
  offsetLonLat,
  SITE_KEYS,
  SITES,
  type CameraPreset,
  type SiteKey,
  type SiteView,
} from './sites';
import { TfSiteController } from './tf-controller';
import { SiteDeviceController } from './site-device-controller';
import { CastleDeviceController } from './castle-controller';
import { CastleGhostController } from './castle-ghost';
import { loadHomeStudio } from './castle-home';
import { RemoteDevicePanel } from './remote-devices';
import { SunController } from './sun';
import { SunPanel } from './sun-panel';
import { CASTLE_DEVICES } from '../config/castle-devices';
import { FACTORY_DEVICES } from '../config/factory-devices';
import { UiShell, type BaseKind, type ChainRow, type ViewKind } from './ui';
import { attachWorldImageryFallback } from './world-imagery';
import { DevicePowerStore } from '../domains/iot/device-power';
import type { TfDevice } from '../domains/iot/types';
import { deviceSite } from '../domains/iot/device-store';

export interface BootstrapResult {
  fusion: FusionApp;
  dispose(): void;
}

/**
 * 从 URL 深链解析初始站点：?site=tf / ?site=castle / ?view=11f / ?device=xxx
 * 除通服大厦的 11 楼深链外，任意站点都可用 ?site=<key> 直接进入。
 */
function resolveInitialSite(params: URLSearchParams): SiteKey {
  const site = params.get('site');
  const wantsTf = site === 'tf' || params.get('view') === '11f' || Boolean(params.get('device'));
  if (wantsTf) return 'tf';
  if (site && (SITE_KEYS as readonly string[]).includes(site)) return site as SiteKey;
  return 'castle';
}

/**
 * 只留通服大厦的设备：城堡的"远程设备"面板用它，
 * 各城市 / 城堡自己设备层上的设备不进这张表。
 */
function tfDevices(devices: readonly TfDevice[]): TfDevice[] {
  return devices.filter((device) => deviceSite(device) === 'tf');
}

/** 按 id 去重：城堡设备既在清单里、又作为固定设备传入，电源库只登记一份 */
function dedupeDevices(devices: readonly TfDevice[]): TfDevice[] {
  const seen = new Set<string>();
  const unique: TfDevice[] = [];
  for (const device of devices) {
    if (seen.has(device.id)) continue;
    seen.add(device.id);
    unique.push(device);
  }
  return unique;
}

/**
 * 应用入口：一个 Cesium Viewer + 一个 Three 场景，同时承载全部建筑节点。
 *
 * 所有站点按真实经纬度放在同一个地球上，站点切换只移动 ENU 原点与相机，
 * 不重建渲染器；站点之间由 SiteLink 按 `SITE_EDGES` 连成一张可见链路网。
 */
export function bootstrap(): BootstrapResult {
  const container = document.getElementById('cesiumContainer');
  if (!container) {
    throw new Error('[bootstrap] 缺少 #cesiumContainer 容器');
  }

  const params = new URLSearchParams(window.location.search);
  const initialSite = resolveInitialSite(params);

  const fusion = createFusion({ container, origin: SITES[initialSite].origin });
  fusion.start();
  const viewer = fusion.cesium.viewer;
  const imagery = attachWorldImageryFallback(viewer);

  const placement = new SitePlacement(fusion, initialSite);
  const link = new SiteLink({ viewer, onSelectSite: (key) => selectSite(key) });

  /** 侧栏链路：全部站点按链路顺序排成一条，第一行起就是入口 */
  const chain: ChainRow[] = SITE_KEYS.map((key, index) => {
    const previous = index > 0 ? SITE_KEYS[index - 1] : null;
    return {
      key,
      label: SITES[key].tabLabel,
      edgeBefore: previous
        ? formatDistance(distanceBetween(previous, key))
        : null,
    };
  });

  const ui = new UiShell(SITE_KEYS.map((key) => SITES[key]), chain, {
    onSelectSite: (key) => selectSite(key),
    onSelectView: (kind) => selectView(kind),
    onSelectBase: (kind) => setBase(kind),
  });

  // 全局太阳：一个太阳照亮所有站点。可移动的是太阳本身——沿轨迹拖，或者直接给高度角；
  // 昼夜只是太阳落到地平线以下的结果，不再是一个可以切换的"状态"。
  let sun: SunController | null = null;
  let powerStore: DevicePowerStore | null = null;
  let lightDeviceIds: string[] = [];
  // 清单要到场景就绪才建好，这里只是给它留个引用，供昼夜联动随时重算照明清单
  let deviceStore: DeviceStore | null = null;
  const sunPanel = new SunPanel({
    onHourAngle: (deg) => sun?.setHourAngle(deg),
    onElevation: (deg) => sun?.setElevationDeg(deg),
    onSeason: (season) => sun?.setSeason(season),
    // 面板拖着轨迹 / 滑杆时把时间按住：拖到哪一刻就是哪一刻，松开后继续按真实速度走
    onDragging: (active) => sun?.setManualHold(active),
  });
  // 照明设备清单会随清单变化（新增 / 删除 / 桥接回填），随用随算，不能只在启动时冻结一次
  const refreshLightIds = (): void => {
    lightDeviceIds = dedupeDevices([...(deviceStore?.list() ?? []), ...CASTLE_DEVICES, ...FACTORY_DEVICES])
      .filter((device) => device.type === 'light')
      .map((device) => device.id);
  };
  const applyNightChange = (night: boolean): void => {
    // 夜间点亮照明类设备，白天熄灭；其余设备保留用户手动开关
    if (powerStore) {
      refreshLightIds();
      for (const id of lightDeviceIds) powerStore.setOn(id, night);
    }
  };
  // Cesium 自带的日 / 月按它自己的时钟画，和我们的太阳会打架：只藏掉圆面；
  // 大气辉光仍然跟着时钟走，所以时钟也要拨到同一时刻。
  if (viewer.scene.sun) viewer.scene.sun.show = false;
  if (viewer.scene.moon) viewer.scene.moon.show = false;
  sun = new SunController({
    scene: fusion.three.scene,
    camera: fusion.three.camera,
    canvas: viewer.scene.canvas,
    latitudeDeg: SITES[initialSite].origin.latitude,
    longitudeDeg: SITES[initialSite].origin.longitude,
    applySun: (direction, elevationDeg) => fusion.three.setSun(direction, elevationDeg),
    setNightFactor: (factor) => {
      fusion.three.setNightFactor(factor);
      // 底图与天空要一起压暗，否则夜里只有模型变暗、地图还是亮的
      imagery.setNight(factor);
    },
    setClock: (utcMs) => {
      viewer.clock.shouldAnimate = false;
      viewer.clock.currentTime = JulianDate.fromDate(new Date(utcMs));
    },
    onChange: (state, trajectory) => {
      sunPanel.update(state, trajectory);
    },
    onNightChange: applyNightChange,
  });

  let activeSite: SiteKey = initialSite;
  let baseChoice: BaseKind = 'satellite';
  let viewKind: ViewKind = 'primary';
  let booted = false;
  let tf: TfSiteController | null = null;
  let castle: CastleDeviceController | null = null;
  let castleGhost: CastleGhostController | null = null;
  let tfError: string | null = null;
  let localPanel: RemoteDevicePanel | null = null;
  let remote: RemoteDevicePanel | null = null;
  let unsubscribeDevices: (() => void) | null = null;
  /** 城堡 / 上海 / 广州 / 香港 各自的设备层控制器 */
  const siteDevices = new Map<SiteKey, SiteDeviceController>();

  // ---------- 相机 ----------

  function applyPreset(site: SiteKey, preset: CameraPreset): void {
    const def = SITES[site];
    // 注视点可以相对站点原点横向平移（米：[东, 北]），城堡内景就靠它盯住娃娃屋
    const [east, north] = preset.targetOffset ?? [0, 0];
    const target = east || north ? offsetLonLat(def.origin, east, north) : def.origin;
    lookAtView(
      viewer.camera,
      target,
      def.groundHeight + preset.height,
      preset.heading,
      preset.pitch,
      preset.range,
    );
  }

  /** 取景对应的视图定义 */
  function viewOf(site: SiteKey, kind: ViewKind): SiteView | undefined {
    const views = SITES[site].views;
    if (kind === 'secondary') return views.secondary;
    if (kind === 'tertiary') return views.tertiary;
    return views.primary;
  }

  /** 取景可以自带光照氛围（娃娃屋内部要更亮更暖） */
  function applyMoodForView(site: SiteKey, kind: ViewKind): void {
    const view = viewOf(site, kind);
    fusion.three.applyMood(view?.mood ?? SITES[site].mood);
  }

  /** 娃娃屋取景时整座城堡虚化，其余取景恢复实体 */
  function applyGhost(site: SiteKey, kind: ViewKind): void {
    const view = viewOf(site, kind);
    castleGhost?.setGhost(site === 'castle' && Boolean(view?.ghost));
  }

  // ---------- 界面刷新 ----------

  function refreshChrome(site: SiteKey, kind: ViewKind): void {
    ui.applySite(SITES[site]);
    ui.setActiveView(kind);
    // 光照 / 雾 / 曝光按站点切换：城堡暖夕阳，城市干净白昼
    applyMoodForView(site, kind);
    // 高德只覆盖国内：境外站点换一套远程瓦片（Esri 卫星 / OSM 街道），底图按钮照常可切
    imagery.setSite(!isOutOfChina(SITES[site].wgs84));
    // 同一个太阳、同一时刻，换的只是纬度：轨迹跟着站点走
    sun?.setSite(SITES[site].origin.latitude, SITES[site].origin.longitude);
    ui.setActiveBase(baseChoice);
  }

  function setBase(kind: BaseKind): void {
    baseChoice = kind;
    imagery.setBase(kind);
    ui.setActiveBase(kind);
  }

  // ---------- 交互 ----------

  function selectSite(next: SiteKey, fly = true): void {
    if (!booted) return;
    activeSite = next;
    viewKind = 'primary';
    placement.setActive(next);
    link.setMode('site');
    tf?.showOverview(false);
    hideSiteDeviceLayers();
    // 侧栏「设备位置」面板是全站共用的元素：交给当前站点写，切站点后数字才不会停在上一个站点
    for (const [key, controller] of siteDevices) controller.setSidebarOwner(key === next);
    refreshChrome(next, 'primary');
    applyGhost(next, 'primary');
    if (fly) applyPreset(next, SITES[next].views.primary.preset);
  }

  /** 除当前站点外，其它站点的设备层一律收起（平台板 + 点位 + 详情面板） */
  function hideSiteDeviceLayers(): void {
    for (const controller of siteDevices.values()) controller.setVisible(false);
  }

  function selectView(kind: ViewKind): void {
    if (!booted) return;

    if (kind === 'world') {
      viewKind = 'world';
      link.setMode('world');
      ui.setActiveView('world');
      // 总览是看全网：城堡恢复实体，设备点 / 楼板 / 掀盖状态一并收起
      castleGhost?.setGhost(false);
      hideSiteDeviceLayers();
      link.focusWorld();
      return;
    }

    if (viewKind === 'world') link.setMode('site');
    viewKind = kind;
    ui.setActiveView(kind);

    // 城堡这类「设备就在现成房间里」的站点：进内景视角（娃娃屋全景 / 客厅）就点亮房间与设备，
    // 不再单独占一个「房间设备」视角；其它情况一律把设备区域收起来
    const roomController = SITES[activeSite].deviceFloor?.rooms?.length
      ? siteDevices.get(activeSite)
      : undefined;
    const roomView = Boolean(roomController) && (kind === 'secondary' || kind === 'tertiary');
    if (kind !== 'device' && !roomView) hideSiteDeviceLayers();

    if (kind === 'device') {
      // 城堡 / 上海 / 广州 / 香港：各有一层屋顶平台，飞过去并显示可点选的点位
      castleGhost?.setGhost(false);
      const controller = siteDevices.get(activeSite);
      if (!controller) {
        // 通服大厦没有这块：回主视角，避免按钮状态卡住
        selectView('primary');
        return;
      }
      controller.setVisible(true);
      controller.focusCamera();
      return;
    }

    if (activeSite === 'tf') {
      if (kind === 'secondary') tf?.showFloor(true);
      else tf?.showOverview(true);
      return;
    }

    const view = viewOf(activeSite, kind);
    if (!view) return;
    applyMoodForView(activeSite, kind);
    applyGhost(activeSite, kind);
    applyPreset(activeSite, view.preset);
    // 房间视角：镜头切好后点亮这两个房间（地面发蓝光 + 设备点位），不另外飞相机；
    // 客厅是贴脸内景，只放设备点位，不铺发光地面（否则蓝面会横穿家具）
    if (roomView) roomController?.setVisible(true, kind !== 'tertiary');
  }

  /** 回当前站点主视角；在总览里按也算退出总览 */
  function resetView(): void {
    if (!booted) return;
    if (viewKind === 'world') link.setMode('site');
    selectView('primary');
  }

  /** 快捷键与手势的落点，逻辑都留在 bootstrap 里 */
  const shortcuts = new Shortcuts(viewer.scene.canvas, {
    goSiteIndex: (index) => {
      const key = SITE_KEYS[index];
      if (key) selectSite(key);
    },
    stepSite: (delta) => {
      const current = SITE_KEYS.indexOf(activeSite);
      const next = SITE_KEYS[(current + delta + SITE_KEYS.length) % SITE_KEYS.length];
      if (next) selectSite(next);
    },
    toggleSecondary: () => {
      if (!booted) return;
      // 站点有几个取景就循环几个：主视角 → 第二视角 → 第三视角 → 主视角
      const order: ViewKind[] = ['primary', 'secondary', 'tertiary'];
      const available = order.filter((kind) => viewOf(activeSite, kind));
      if (available.length <= 1) {
        resetView();
        return;
      }
      const index = available.indexOf(viewKind);
      selectView(available[(index + 1) % available.length] ?? 'primary');
    },
    toggleWorld: () => {
      if (!booted) return;
      selectView(viewKind === 'world' ? 'primary' : 'world');
    },
    toggleBase: () => {
      if (!booted) return;
      setBase(baseChoice === 'satellite' ? 'street' : 'satellite');
    },
    resetView: () => resetView(),
    escape: () => {
      if (ui.keyHelpOpen) {
        ui.closeKeyHelp();
        return;
      }
      if (ui.isSidebarOpen) {
        ui.closeSidebar();
        return;
      }
      if (tf?.closeDevicePanel()) return;
      const deviceController = siteDevices.get(activeSite);
      if (deviceController?.closePanel()) return;
      if (viewKind !== 'primary') resetView();
    },
    orbit: (deltaHeading, deltaPitch) => {
      if (!booted) return;
      const def = SITES[activeSite];
      // 绕行要以「当前取景」的注视点为轴：内景取景盯的是车间里 3.4 m 高的注视点、
      // 设备层取景盯的是某层楼板，若仍按主视角（地面 27 m、range 300）去绕，
      // 镜头会被甩到厂房 / 塔楼外面。设备层没有 preset，轴点由控制器算（与 focusCamera 同源）。
      const device = viewKind === 'device' ? siteDevices.get(activeSite)?.orbitAnchor() : undefined;
      let target;
      let height: number;
      let range: number;
      let pitch: number;
      if (device) {
        target = device.lonLat;
        height = device.height;
        range = device.range;
        pitch = device.pitch;
      } else {
        const preset = (viewOf(activeSite, viewKind) ?? def.views.primary).preset;
        const [east, north] = preset.targetOffset ?? [0, 0];
        target = east || north ? offsetLonLat(def.origin, east, north) : def.origin;
        height = preset.height;
        range = preset.range;
        pitch = preset.pitch;
      }
      orbitAround(viewer.camera, target, def.groundHeight + height, deltaHeading, deltaPitch, {
        // 内景取景允许把镜头贴到注视点跟前（占位 12 m），俯仰也别被地球视角的 −8° 卡住
        minRange: Math.max(1, range * 0.25),
        // 俯仰区间：下界不低于 −85°（过了天底相机会翻身），上界不能等于 preset.pitch——
        // 内景 preset 本来就是 −5°，卡在自己身上会让↑键彻底失效；留 8° 余量给↑，最多抬到 −1°
        pitchRange: [
          Math.max(-85, pitch - 60),
          Math.min(-1, Math.max(-8, pitch + 8)),
        ],
      });
    },
    zoom: (factor) => {
      if (!booted) return;
      zoomBy(viewer.camera, factor);
    },
    pan: (deltaX, deltaY) => {
      if (!booted) return;
      panByPixels(viewer.camera, deltaX, deltaY);
    },
    toggleHelp: () => ui.toggleKeyHelp(),
  });
  // 双击交给"复位视角"；滚轮交给快捷键层（捏合才缩放）。
  // 滚轮缩放是 ScreenSpaceCameraController 内部挂的动作，removeInputAction(WHEEL) 摘不掉，
  // 只有 enableZoom 能关；关掉后触屏双指缩放也一起停了，由 Shortcuts 自己实现捏合。
  viewer.screenSpaceEventHandler.removeInputAction(
    ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
  );
  viewer.scene.screenSpaceCameraController.enableZoom = false;

  // ---------- 模型 ----------

  const castleAsset = loadCastleModel();
  fusion.three.scene.add(castleAsset.root);
  placement.attach('castle', castleAsset.root);

  refreshChrome(initialSite, 'primary');
  applyPreset(initialSite, SITES[initialSite].views.primary.preset);

  // 点位呼吸动画
  let rafId = 0;
  const tick = (now: number): void => {
    tf?.update(now);
    castle?.update(now);
    for (const controller of siteDevices.values()) controller.update(now);
    sun?.update();
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  // ---------- 状态栏 ----------

  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  deviceState.patch({ device: isMobile ? 'mobile' : 'desktop' });

  const statusTimer = window.setInterval(() => {
    const state = deviceState.get();
    const camera = getCurrentLonLat(viewer.camera);
    const cameraHeight = Math.max(0, Math.round(camera.height ?? 0));
    const site = SITES[activeSite];

    ui.setHud(
      `设备 ${state.device} | 融合 ${state.fusionReady ? '就绪' : '未就绪'} | FPS ${state.fps.toFixed(1)}`,
    );
    ui.setStatus(
      `中心 ${site.wgs84.longitude.toFixed(5)}, ${site.wgs84.latitude.toFixed(5)} | 相机高度 ${cameraHeight}m`,
    );
    ui.setTfStatus(
      tfError
        ? `通服大厦资源加载异常：${tfError}`
        : `南京 | 通服大厦 | 相机高度 ${cameraHeight} m | FPS ${state.fps.toFixed(0)}`,
    );
  }, 500);

  // ---------- 城市节点模型 ----------

  /** 各站点模型根节点：设备层控制器要挂在它下面，点位才会跟着站点一起摆 */
  const siteRoots = new Map<SiteKey, Object3D>();

  /** 注册表里带 `model` 的站点统一走通用加载器：按目标高度缩放后挂到 ENU 原点 */
  async function loadCitySites(): Promise<void> {
    const base = import.meta.env.BASE_URL;
    const loaded = await Promise.all(
      SITE_KEYS.map(async (key) => {
        const model = SITES[key].model;
        if (!model) return null;
        try {
          const root = await loadCityBuilding({
            url: `${base}${model.url}`,
            targetHeight: model.targetHeight,
            rotationDeg: model.rotationDeg,
            realistic: model.realistic,
            name: `site-${key}`,
          });
          return { key, root };
        } catch (error) {
          console.error(`[city] ${key} 模型加载失败`, error);
          return null;
        }
      }),
    );

    for (const item of loaded) {
      if (!item) continue;
      fusion.three.scene.add(item.root);
      placement.attach(item.key, item.root);
      siteRoots.set(item.key, item.root);
    }
  }

  // ---------- 异步加载通服大厦 ----------

  async function init(): Promise<void> {
    const modelUrl = `${import.meta.env.BASE_URL}${tfDistrictConfig.model.url}`;
    // 设备清单真源：模型锚点 + 页面新增 / 删除记录（桥接服务在线时落到服务端）
    const store = new DeviceStore();
    deviceStore = store;
    const devicesPromise = store.init().catch((error: unknown) => {
      console.warn('[tf] 设备清单加载失败', error);
    });

    await castleAsset.ready;

    // 娃娃屋搬进城堡内院：作为城堡根节点的子节点，跟着城堡一起被摆放
    let homeStudio: Group | null = null;
    try {
      homeStudio = await loadHomeStudio();
      castleAsset.root.add(homeStudio);
    } catch (error) {
      console.error('[castle] 娃娃屋加载失败', error);
    }
    // 虚化控制器排除娃娃屋自己：城堡退场，娃娃屋保持实体
    castleGhost = new CastleGhostController(castleAsset.root, homeStudio ?? undefined);

    await loadCitySites();

    const tfResult = await loadTfDistrictModel(modelUrl)
      .then((asset) => ({ ok: true as const, asset }))
      .catch((error: unknown) => ({ ok: false as const, error }));

    await devicesPromise;

    // 城堡自带的 5 台设备直接登记进设备清单真源（site = castle）：
    // 「本站设备」面板、点位、拖拽、增删与 CTWing 同步都只认这一份，数字不会再说 0 台
    store.seedBase(CASTLE_DEVICES);
    // 食品工厂的 17 台产线 / 公用工程设备同样登记进清单真源（site = factory）
    store.seedBase(FACTORY_DEVICES);

    const devices = store.list();

    // 开关状态全站共享：城堡的本地 / 远程面板与大厦的现场开关读写同一份
    const allDevices = dedupeDevices([...devices, ...CASTLE_DEVICES, ...FACTORY_DEVICES]);
    const power = new DevicePowerStore(allDevices);
    powerStore = power;
    lightDeviceIds = allDevices.filter((device) => device.type === 'light').map((device) => device.id);
    // 对齐当前昼夜状态：夜里亮、白天灭，进页面就和太阳一致，不等下一次昼夜切换
    refreshLightIds();
    for (const id of lightDeviceIds) power.setOn(id, sun?.isNight() === true);
    localPanel = new RemoteDevicePanel(CASTLE_DEVICES, power, {
      listId: 'localList',
      countId: 'localCount',
      label: '本地设备',
    });
    // 远程设备面板只列通服大厦的设备：城堡 / 城市有了自己的设备层后不再混进来
    remote = new RemoteDevicePanel(tfDevices(store.list()), power, {
      listId: 'remoteList',
      countId: 'remoteCount',
      label: '远程设备',
    });
    // 远程设备面板跟着清单走：大厦里新增 / 删除的设备立刻反映到城堡页面
    unsubscribeDevices = store.subscribe(() => {
      remote?.setDevices(tfDevices(store.list()));
      const lights = store.list().filter((device) => device.type === 'light');
      if (lights.length) powerStore?.register(lights);
      refreshLightIds();
    });
    castle = new CastleDeviceController(castleAsset.root, CASTLE_DEVICES, power, false);

    // 城堡 / 上海 / 广州 / 香港：各挂一层屋顶设备层，可独立增删与拖动
    siteRoots.set('castle', castleAsset.root);
    for (const [key, root] of siteRoots) {
      const floor = SITES[key].deviceFloor;
      if (!floor) continue;
      siteDevices.set(
        key,
        new SiteDeviceController({ site: key, fusion, store, power, root, floor }),
      );
    }

    if (tfResult.ok) {
      const asset = tfResult.asset;
      asset.root.rotation.y = (tfDistrictConfig.model.rotationDeg * Math.PI) / 180;
      fusion.three.scene.add(asset.root);
      placement.attach('tf', asset.root);

      // 11F 标准层内景：按平面图建的整层办公室，缩放摆到 11F 参考楼板上
      let office = null;
      if (asset.floor11) {
        try {
          office = await loadOfficeFloor({
            url: `${import.meta.env.BASE_URL}models/tf-office-floor.glb`,
            districtRoot: asset.root,
            slab: asset.floor11,
          });
          asset.root.add(office.root);
        } catch (error) {
          console.error('[tf] 标准层内景加载失败', error);
        }
      }

      const controller = new TfSiteController({
        fusion,
        model: asset,
        store,
        power,
        office,
        isActive: () => activeSite === 'tf',
        onModeChange: (mode) => {
          if (activeSite !== 'tf' || viewKind === 'world') return;
          ui.setActiveView(mode === 'floor11' ? 'secondary' : 'primary');
        },
      });
      tf = controller;

      // URL 深链：?site=tf&view=11f[&device=11f_temp_east]（旧链接 ?view=office 一并按 11 楼处理）
      const initialDevice = params.get('device');
      const tfView = params.get('view');
      if (activeSite === 'tf' && (tfView === '11f' || tfView === 'office' || initialDevice)) {
        controller.showFloor(false);
        const preset = tfDistrictConfig.camera.office;
        const def = SITES.tf;
        lookAtView(
          viewer.camera,
          def.origin,
          def.groundHeight + preset.height,
          preset.heading,
          preset.pitch,
          preset.range,
        );
        ui.setActiveView('secondary');
        if (initialDevice) controller.selectDevice(initialDevice, false);
      }
    } else {
      console.error('[tf] 模型加载失败', tfResult.error);
      tfError = tfResult.error instanceof Error ? tfResult.error.message : String(tfResult.error);
    }

    ui.hideLoading();
    booted = true;

    // 侧栏「设备位置」面板先交给起始站点写（其它站点只在切入时才接管）
    for (const [key, controller] of siteDevices) controller.setSidebarOwner(key === activeSite);

    // URL 深链：?site=<key>&view=device 直接进设备区域（城堡这类有现成房间的站点落到「娃娃屋全景」）
    if (params.get('view') === 'device') {
      if (activeSite === 'tf' || SITES[activeSite].deviceFloor?.rooms?.length) selectView('secondary');
      else selectView('device');
    }
  }

  void init().catch((error: unknown) => {
    console.error('[bootstrap] 初始化失败', error);
    ui.showError(`加载失败：${error instanceof Error ? error.message : String(error)}`);
    ui.setTfStatus('加载失败');
  });

  // 调试入口：?debug=1 暴露运行时对象，便于排查模型位置与相机
  if (params.get('debug') === '1') {
    (window as unknown as Record<string, unknown>).__wanlon = { fusion, placement, link, shortcuts, sun };
    // 位置自检：把娃娃屋、大厅衬板地板、房间墙的实测包围盒写进 DOM，外部可直接读取
    const measureBoxes = (): void => {
      const scene = fusion.three.scene;
      const rows: Array<Record<string, unknown>> = [];
      scene.traverse((obj) => {
        const name = String(obj.name || '');
        if (!name) return;
        if (!/home-studio|hall|Palas/i.test(name)) return;
        obj.updateWorldMatrix(true, true);
        const box = new Box3().setFromObject(obj);
        if (!Number.isFinite(box.min.x)) return;
        rows.push({
          name,
          min: box.min.toArray().map((v) => Math.round(v * 100) / 100),
          max: box.max.toArray().map((v) => Math.round(v * 100) / 100),
        });
      });
      document.body.setAttribute('data-debug-boxes', JSON.stringify(rows).slice(0, 12000));
    };
    // 大厅实测：从大厅中心上方往下打一条射线找地面，再横向量四面墙
    const measureHall = (): void => {
      try {
        const scene = fusion.three.scene;
        const solids: Object3D[] = [];
        scene.traverse((obj) => {
          if ((obj as { isMesh?: boolean }).isMesh === true) solids.push(obj);
        });
        const ray = new Raycaster();
        const floors: number[] = [];
        const samples: Array<[number, number]> = [
          [11.5, -12.5],
          [11.5, 0.5],
          [-1, -12.5],
          [-1, 0.5],
          [12.9, -12.5],
        ];
        for (const [sx, sz] of samples) {
          ray.set(new Vector3(sx, 130, sz), new Vector3(0, -1, 0));
          ray.far = 8;
          const h0 = ray.intersectObjects(solids, false)[0];
          floors.push(h0 ? Math.round(h0.point.y * 100) / 100 : 0);
        }
        const probes: Record<string, number | null> = {};
        const dirs: Record<string, [number, number]> = {
          east: [1, 0],
          west: [-1, 0],
          north: [0, 1],
          south: [0, -1],
        };
        for (const key of Object.keys(dirs)) {
          const [dx, dz] = dirs[key];
          const r2 = new Raycaster();
          r2.set(new Vector3(12.9, 129.4, -5.25), new Vector3(dx, 0, dz));
          r2.far = 30;
          const h2 = r2.intersectObjects(solids, false)[0];
          probes[key] = h2 ? Math.round(h2.distance * 100) / 100 : null;
        }
        document.body.setAttribute(
          'data-debug-hall',
          JSON.stringify({ floors, probes }),
        );
      } catch (error) {
        document.body.setAttribute('data-debug-hall', `ERR:${String(error)}`);
      }
    };
    for (const delay of [6000, 12000, 20000]) {
      window.setTimeout(() => {
        measureBoxes();
        measureHall();
      }, delay);
    }
  }

  return {
    fusion,
    dispose() {
      window.clearInterval(statusTimer);
      cancelAnimationFrame(rafId);
      shortcuts.dispose();
      tf?.dispose();
      for (const controller of siteDevices.values()) controller.dispose();
      siteDevices.clear();
      castle?.dispose();
      castleGhost?.dispose();
      localPanel?.dispose();
      remote?.dispose();
      unsubscribeDevices?.();
      sun?.dispose();
      sunPanel.dispose();
      ui.dispose();
      link.dispose();
      fusion.stop();
    },
  };
}


