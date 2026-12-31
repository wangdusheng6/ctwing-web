/**
 * 坐标与状态的基础类型定义。
 * 统一量纲约定：
 *  - 经纬度：度（WGS84）
 *  - ECEF / ENU：米
 */

/** WGS84 经纬度（度） */
export interface LonLat {
  longitude: number;
  latitude: number;
  /** 椭球高（米），缺省为 0 */
  height?: number;
}

/** 地心地固直角坐标（ECEF），米 */
export interface ECEF {
  x: number;
  y: number;
  z: number;
}

/** 局部切平面坐标（ENU：东-北-天），米 */
export interface ENU {
  east: number;
  north: number;
  up: number;
}
