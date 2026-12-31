import type { LonLat } from '../shared/types/coords';

/** 相机取景预设：height 为相对场景原点的高度（米），heading/pitch 为度，range 为相机到目标距离（米） */
export interface ViewPreset {
  height: number;
  heading: number;
  pitch: number;
  range: number;
}

export interface DeviceViewPreset {
  heading: number;
  pitch: number;
  range: number;
}

export interface TfDistrictConfig {
  name: string;
  address: string;
  /** 场景原点（WGS84，度），用于 Cesium 地球定位 */
  origin: LonLat;
  model: {
    url: string;
    devicesUrl: string;
    /** 模型绕 Y 轴旋转（度），用于和影像底图对齐 */
    rotationDeg: number;
    /** 模型根节点平移（Three ENU 米：x 东、y 上、z 南） */
    offset: [number, number, number];
  };
  floors: {
    id: string;
    label: string;
    upperFloorIds: string[];
    facadeId: string;
  };
  camera: {
    overview: ViewPreset;
    floor11: ViewPreset;
    /** 11F 标准层内景：俯视整层平面（目标点由控制器按楼板位置算） */
    office: ViewPreset;
    device: DeviceViewPreset;
  };
}

export const tfDistrictConfig: TfDistrictConfig = {
  name: '通服大厦',
  address: '江苏省南京市秦淮区中山南路501号',
  // 由 360 地图 GCJ-02 坐标 118.7811475, 32.020221 转换到 WGS84（Cesium 影像底图使用 WGS84）。
  origin: { longitude: 118.775944, latitude: 32.022267, height: 0 },
  model: {
    // 写实版：主楼用程序化复原的通服塔楼替换原来的线框占位体，
    // 11 楼视角仍靠名为 TFbuilding 的幕墙网格做半透明处理
    url: 'models/tf-district/TFDistrict-tongfu.glb',
    devicesUrl: 'config/tf-district.devices.json',
    rotationDeg: 0,
    offset: [0, 0, 0],
  },
  floors: {
    id: '11floor',
    label: '11F',
    upperFloorIds: ['12floor', '13floor'],
    facadeId: 'TFbuilding',
  },
  camera: {
    overview: { height: 42, heading: -18, pitch: -38, range: 860 },
    floor11: { height: 31, heading: -30, pitch: -20, range: 118 },
    // 11 楼：内景整层俯视（娃娃屋式），机位比鸟瞰压平一点，
    // 既看得到这一层平面，也看得到上面那截浮起来的塔身（相机必须低于切口高度）
    office: { height: 31.6, heading: 130, pitch: -14, range: 104 },
    device: { heading: -32, pitch: -24, range: 64 },
  },
};






