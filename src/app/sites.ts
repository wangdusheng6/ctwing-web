import { Cartesian3, Cartographic, EllipsoidGeodesic } from 'cesium';
import { sceneConfig } from '../config/scene';
import { tfDistrictConfig } from '../config/tf-district';
import { lonLatToCartesian } from '../domains/fusion';
import type { SceneMood } from '../domains/three/runtime/scene';
import { toImageryCoords } from '../shared/geo/gcj02';
import type { LonLat } from '../shared/types/coords';

export type SiteKey = 'castle' | 'tf' | 'shanghai' | 'guangzhou' | 'hongkong' | 'factory';

/**
 * 取景预设：
 * - height 为注视点相对站点地面的高度（米）
 * - heading / pitch 为度，range 为相机到注视点的距离（米）
 * - targetOffset 为注视点相对站点原点的水平偏移（米：[东, 北]）
 */
export interface CameraPreset {
  height: number;
  heading: number;
  pitch: number;
  range: number;
  /** 注视点相对站点原点的水平偏移（米：[东, 北]） */
  targetOffset?: [number, number];
}

/** 工具栏上的一个取景按钮 */
export interface SiteView {
  label: string;
  preset: CameraPreset;
  /** 取景时把本站点模型整体虚化（对标通服大厦 11 楼的幕墙半透明） */
  ghost?: boolean;
  /** 覆盖站点默认光照氛围 */
  mood?: SceneMood;
}

/** 站点模型：GLB 地址 + 目标高度（米），缩放由 loader 按包围盒自动算 */
export interface SiteModel {
  url: string;
  targetHeight: number;
  rotationDeg: number;
  /** 写实模型：加载时保留 Blender 导出的 PBR 材质 */
  realistic?: boolean;
}

/** 设备层里的一个房间：楼体内部一块矩形地面，设备就摆在这个房间里 */
export interface SiteDeviceRoom {
  /** 房间名：出现在设备清单里 */
  label: string;
  /** 房间中心（站点局部坐标，x 东 / z 南）与地面标高（米） */
  center: [number, number];
  floor: number;
  /** 房间内可放设备的净尺寸（米） */
  width: number;
  depth: number;
  /** true = 这间屋小、家具多，只铺一层淡淡的蓝光面（不描边也不做拾取高亮框） */
  pickOnly?: boolean;
}

/**
 * 站点设备层：建筑内部某一层里能放设备的区域。
 * 通服大厦用模型自带的 11 楼楼板；城堡用主楼里现成的两个房间（大厅 / 娃娃屋客厅）；
 * 其余三座塔楼没有室内模型，就在楼体内部某标高上按该层横截面铺一块楼板。
 */
export interface SiteDeviceFloor {
  /** 楼层名：出现在设备清单、详情面板与表单提示里 */
  label: string;
  /** CTWing 设备编号前缀（deviceSn 默认值用它） */
  code: string;
  /** 楼层标高（米，站点局部 +y，从建筑底面算起） */
  height: number;
  /** 单块楼板边长（米）；给了 rooms 时只作兜底 */
  size: number;
  /** 取景朝向（度） */
  heading: number;
  /** 取景俯仰（度，负值俯视） */
  pitch: number;
  /** 这一层里现成的房间（不给就按该层横截面自动量一块楼板） */
  rooms?: SiteDeviceRoom[];
}

export interface SiteDefinition {
  key: SiteKey;
  /** 顶栏站点标签 */
  tabLabel: string;
  /** 地球上的锚点标签 */
  mapLabel: string;
  /** 侧栏「场景信息」里的位置说明：城市 · 片区（可带街道） */
  place?: string;
  /** 侧栏「场景信息」里的设备位置说明：设备摆在模型的哪一处 */
  deviceSpot?: string;
  /** 设备所在层的标高（米）；塔楼不填时取 deviceFloor.height */
  deviceLevel?: number;
  title: string;
  windowTitle: string;
  /** 真实 WGS84 坐标：仅用于界面展示与记录，不参与摆放 */
  wgs84: LonLat;
  /**
   * 场景定位坐标，也是该站点激活时的 ENU 原点。
   * 国内站点已换算到 GCJ-02，为的是和 GCJ-02 的影像底图对齐；
   * 境外站点（城堡）与 WGS84 相同。
   */
  origin: LonLat;
  /** 地面高度（米） */
  groundHeight: number;
  /** 该站点的光照氛围：城堡夕阳、城市白昼 */
  mood: SceneMood;
  /** 原点的 ECEF 坐标，用于把其它站点换算到当前 ENU */
  ecef: Cartesian3;
  /** 模型相对 ENU 原点的微调（米：x 东、y 上、z 南） */
  modelOffset: [number, number, number];
  views: {
    primary: SiteView;
    /** 第二取景：通服大厦用 11 楼，城堡用娃娃屋全景 */
    secondary?: SiteView;
    /** 第三取景：城堡的客厅内景 */
    tertiary?: SiteView;
  };
  /** 由 app 层通用加载的模型；城堡和通服大厦各有专用加载器，所以不填 */
  model?: SiteModel;
  /** 站点自己的设备层（通服大厦用模型里的 11 楼楼板，不填这里） */
  deviceFloor?: SiteDeviceFloor;
}

const castleGroundHeight = sceneConfig.origin.height ?? 0;
const tfGroundHeight = tfDistrictConfig.origin.height ?? 0;

/** 真实经纬度（WGS84）——写在这里，定位时再换成影像坐标系 */
const WGS84: Record<SiteKey, LonLat> = {
  castle: sceneConfig.origin,
  tf: tfDistrictConfig.origin,
  shanghai: { longitude: 121.49526, latitude: 31.2419, height: 0 },
  guangzhou: { longitude: 113.31889, latitude: 23.10889, height: 0 },
  hongkong: { longitude: 114.16139, latitude: 22.27923, height: 0 },
  factory: { longitude: 118.8296, latitude: 31.77820, height: 0 },
};

/**
 * 影像底图（高德卫星）是 GCJ-02 切瓦片，直接按 WGS84 摆放会整体偏出 400~600 m。
 * 统一把定位坐标换到影像坐标系，模型才压回它自己的街区；境外站点原样返回。
 */
function siteOrigin(key: SiteKey): LonLat {
  return toImageryCoords(WGS84[key]);
}

/** 每度经度/纬度对应的米数（用于把米制偏移换算成经纬度） */
const METERS_PER_DEGREE = 111_320;

/**
 * 把站点原点在水平方向挪动若干米，得到新的经纬度。
 * 城堡内景取景要盯住内院里的娃娃屋，就靠它把注视点从站点原点挪过去。
 */
export function offsetLonLat(origin: LonLat, east: number, north: number): LonLat {
  const latitude = origin.latitude + north / METERS_PER_DEGREE;
  const longitude =
    origin.longitude + east / (METERS_PER_DEGREE * Math.cos((origin.latitude * Math.PI) / 180));
  return { longitude, latitude, height: origin.height };
}

/** 城市塔楼的取景按建筑高度换算，改高度不用再手调相机 */
function towerView(label: string, heightMeters: number): SiteView {
  return {
    label,
    preset: {
      height: Math.round(heightMeters * 0.35),
      heading: -22,
      pitch: -22,
      range: Math.round(heightMeters * 3.2),
    },
  };
}

/**
 * 站点注册表：一个 Cesium 地球上共存的建筑节点。
 * 每个站点只描述"我在哪、我的模型怎么摆、我有哪些取景"，
 * 渲染与切换逻辑在 bootstrap / placement / link 中完成。
 */
export const SITES: Record<SiteKey, SiteDefinition> = {
  castle: {
    key: 'castle',
    tabLabel: '巴伐利亚 | 我的城堡',
    mapLabel: '巴伐利亚 | 我的城堡',
    place: '巴伐利亚山区 · 山顶城堡',
    deviceSpot: '主楼大厅 · 娃娃屋客厅',
    title: '我的城堡',
    windowTitle: '我的城堡 | 多站点数字孪生',
    wgs84: WGS84.castle,
    origin: siteOrigin('castle'),
    groundHeight: castleGroundHeight,
    mood: 'sunset',
    ecef: lonLatToCartesian(siteOrigin('castle')),
    modelOffset: [0, 0, 0],
    views: {
      primary: {
        label: '城堡视角',
        preset: {
          height: sceneConfig.targetHeight - castleGroundHeight,
          heading: sceneConfig.heading,
          pitch: sceneConfig.pitch,
          range: sceneConfig.viewRange,
        },
      },
      // 娃娃屋全景：相机退到主楼大厅南侧的内院，越过虚化的城堡看进大厅。
      // 顶棚木梁、北墙拱券窗与红地毯把"房间"交代清楚，娃娃屋就站在大厅的石板地上。
      secondary: {
        label: '娃娃屋全景',
        preset: {
          height: 129.2,
          heading: 25,
          pitch: -4.4,
          range: 15.6,
          targetOffset: [5.5, 4.6],
        },
        ghost: true,
        mood: 'home',
      },
      // 客厅内景：机位站到大厅南侧，平视望进娃娃屋的起居室，
      // 画面四周还留得住大厅的石凳、拱券窗和地毯。
      tertiary: {
        label: '客厅',
        preset: {
          height: 128.8,
          heading: 26,
          pitch: -15,
          range: 8.7,
          targetOffset: [3.2, 4.3],
        },
        ghost: true,
        mood: 'home',
      },
    },
    // 城堡的设备就放在主楼首层现成的那两个房间里（不是屋顶、也不另铺假楼板）：
    // 大厅是模型里凿出来的房间（净空 16 × 17.5 m，石板地面 128.21），娃娃屋的客厅站在大厅里。
    deviceFloor: {
      label: '城堡 · 设备层',
      code: 'WLCS',
      height: 128.33,
      size: 16,
      heading: 25,
      pitch: -12,
      rooms: [
        { label: '主楼大厅', center: [5.5, -5.25], floor: 128.33, width: 16, depth: 17.5 },
        { label: '娃娃屋客厅', center: [5.5, -5.77], floor: 128.33, width: 8.2, depth: 7.1, pickOnly: true },
      ],
    },
  },
  tf: {
    key: 'tf',
    tabLabel: '南京 | 通服大厦',
    mapLabel: '南京 | 通服大厦',
    place: '南京 · 秦淮 · 中山南路',
    deviceSpot: '11F 内景工位',
    deviceLevel: 31,
    title: '智慧楼宇管理',
    windowTitle: '通服大厦 | 智慧楼宇管理',
    wgs84: WGS84.tf,
    origin: siteOrigin('tf'),
    groundHeight: tfGroundHeight,
    mood: 'twin',
    ecef: lonLatToCartesian(siteOrigin('tf')),
    modelOffset: tfDistrictConfig.model.offset,
    views: {
      primary: { label: '片区全景', preset: tfDistrictConfig.camera.overview },
      // 11 楼就是这一层本身：立面半透明，露出带家具的整层内景与设备点位
      secondary: { label: '11 楼', preset: tfDistrictConfig.camera.office },
    },
  },
  shanghai: {
    key: 'shanghai',
    tabLabel: '上海 | 陆家嘴',
    mapLabel: '上海 | 东方明珠',
    place: '上海 · 浦东 · 陆家嘴',
    deviceSpot: '陆家嘴 · 设备层',
    title: '东方明珠',
    windowTitle: '东方明珠 | 多站点数字孪生',
    wgs84: WGS84.shanghai,
    origin: siteOrigin('shanghai'),
    groundHeight: 0,
    mood: 'daylight',
    ecef: lonLatToCartesian(siteOrigin('shanghai')),
    modelOffset: [0, 0, 0],
    views: { primary: towerView('塔楼视角', 180) },
    deviceFloor: { label: '陆家嘴 · 设备层', code: 'WLSH', height: 110, size: 60, heading: -20, pitch: -32 },
    model: {
      url: 'models/city/building-skyscraper-a/building-skyscraper-a.glb',
      targetHeight: 180,
      rotationDeg: 28,
      realistic: true,
    },
  },
  guangzhou: {
    key: 'guangzhou',
    tabLabel: '广州 | 珠江新城',
    mapLabel: '广州 | 广州塔',
    place: '广州 · 天河 · 珠江新城',
    deviceSpot: '珠江新城 · 设备层',
    title: '广州塔',
    windowTitle: '广州塔 | 多站点数字孪生',
    wgs84: WGS84.guangzhou,
    origin: siteOrigin('guangzhou'),
    groundHeight: 0,
    mood: 'daylight',
    ecef: lonLatToCartesian(siteOrigin('guangzhou')),
    modelOffset: [0, 0, 0],
    views: { primary: towerView('塔楼视角', 140) },
    deviceFloor: { label: '珠江新城 · 设备层', code: 'WLGZ', height: 96, size: 60, heading: -16, pitch: -32 },
    model: {
      url: 'models/city/building-skyscraper-b/building-skyscraper-b.glb',
      targetHeight: 140,
      rotationDeg: -15,
      realistic: true,
    },
  },
  hongkong: {
    key: 'hongkong',
    tabLabel: '香港 | 中环',
    mapLabel: '香港 | 中银大厦',
    place: '香港 · 中西区 · 中环',
    deviceSpot: '中环 · 设备层',
    title: '中银大厦',
    windowTitle: '中银大厦 | 多站点数字孪生',
    wgs84: WGS84.hongkong,
    origin: siteOrigin('hongkong'),
    groundHeight: 0,
    mood: 'daylight',
    ecef: lonLatToCartesian(siteOrigin('hongkong')),
    modelOffset: [0, 0, 0],
    views: { primary: towerView('楼宇视角', 60) },
    deviceFloor: { label: '中环 · 设备层', code: 'WLHK', height: 36, size: 48, heading: -22, pitch: -32 },
    model: {
      url: 'models/city/low-detail-building-a/low-detail-building-a.glb',
      targetHeight: 60,
      rotationDeg: 10,
      realistic: true,
    },
  },
  // 食品饮料工厂：全厂区（灌装车间 + 原料仓 + 成品仓 + 冷库 + 动力站 + 办公研发楼 + 储罐区 + 梦工厂）。
  // 模型由 scripts/build-factory.py 程序化生成（卫岗式高模：深蓝光伏屋顶 + 玻璃参观通道 + 罐区 + 管廊），
  // 真实米制尺度，targetHeight 取厂区实际最高点。
  factory: {
    key: 'factory',
    tabLabel: '南京 | 食品工厂',
    mapLabel: '南京 | 食品工厂',
    place: '南京 · 江宁 · 禄口',
    deviceSpot: '灌装车间 · 产线工位',
    title: '食品工厂',
    windowTitle: '食品工厂 | 多站点数字孪生',
    wgs84: WGS84.factory,
    origin: siteOrigin('factory'),
    groundHeight: 0,
    mood: 'daylight',
    ecef: lonLatToCartesian(siteOrigin('factory')),
    modelOffset: [0, 0, 0],
    views: {
      primary: {
        label: '厂区全景',
        preset: { height: 27, heading: -32, pitch: -27, range: 300 },
      },
      // 灌装车间：机位压在车间地面、站在产线北侧，视线顺输送带看过去（相机在厂房内部）
      secondary: {
        label: '灌装车间',
        preset: { height: 3.4, heading: 90, pitch: -5, range: 12, targetOffset: [0, 2] },
      },
    },
    deviceFloor: {
      label: '灌装车间 · 设备层',
      code: 'WLFAC',
      height: 1.2,
      size: 72,
      heading: -74,
      pitch: -16,
      rooms: [
        { label: '灌装车间', center: [2, 0], floor: 1.2, width: 66, depth: 34 },
        { label: '调配区', center: [-28, 0], floor: 1.2, width: 10, depth: 20 },
        { label: 'CIP 站', center: [-14, 2], floor: 1.2, width: 8, depth: 12 },
        { label: '冷库', center: [46, -4], floor: 1.2, width: 13, depth: 11 },
        { label: '成品仓', center: [54, 30], floor: 1.2, width: 32, depth: 19 },
        { label: '动力站', center: [52, -30], floor: 1.2, width: 15, depth: 10 },
        { label: '储罐区', center: [-74, 0], floor: 1.2, width: 6, depth: 30 },
      ],
    },
    model: {
      url: 'models/factory/food-plant.glb',
      // 目标高度 = 模型自身包围盒高度（17.9 m：办公研发楼屋面 15.4 + 屋面机组/水箱），
      // 缩放系数正好 1.0，厂区与卫星影像保持 1:1 真实米制。
      targetHeight: 17.9,
      rotationDeg: 0,
      realistic: true,
    },
  },
};

export const SITE_KEYS: readonly SiteKey[] = [
  'castle',
  'tf',
  'shanghai',
  'guangzhou',
  'hongkong',
  'factory',
];

/**
 * 链路拓扑：按顺序连成一条网。
 * 增删站点时只改这里，link.ts 会自动按此生成每一条弧线。
 */
export const SITE_EDGES: ReadonlyArray<readonly [SiteKey, SiteKey]> = [
  ['castle', 'tf'],
  ['tf', 'shanghai'],
  ['shanghai', 'guangzhou'],
  ['guangzhou', 'hongkong'],
  ['hongkong', 'factory'],
];

const geodesicCache = new Map<string, number>();

/** 两个站点之间的地表大圆距离（米） */
export function distanceBetween(a: SiteKey, b: SiteKey): number {
  const cacheKey = a < b ? `${a}|${b}` : `${b}|${a}`;
  const cached = geodesicCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const geodesic = new EllipsoidGeodesic(
    Cartographic.fromCartesian(SITES[a].ecef),
    Cartographic.fromCartesian(SITES[b].ecef),
  );
  const distance = geodesic.surfaceDistance;
  geodesicCache.set(cacheKey, distance);
  return distance;
}

const kilometerFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

/** 8 652 000 → "8,652 km"；不足 1 km 时用米 */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${kilometerFormatter.format(Math.round(meters / 1000))} km`;
}

