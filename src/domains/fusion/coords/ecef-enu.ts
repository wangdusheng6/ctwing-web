import {
  Cartesian3,
  Cartographic,
  Math as CesiumMath,
  Matrix4,
  Transforms,
} from 'cesium';
import { Vector3 } from 'three';
import type { ECEF, ENU, LonLat } from '../../../shared/types/coords';

/** 经纬度 → ECEF Cartesian3 */
export function lonLatToCartesian(lonLat: LonLat, result?: Cartesian3): Cartesian3 {
  return Cartesian3.fromDegrees(
    lonLat.longitude,
    lonLat.latitude,
    lonLat.height ?? 0,
    undefined,
    result,
  );
}

/** ECEF Cartesian3 → 经纬度 */
export function cartesianToLonLat(cartesian: Cartesian3): LonLat {
  const cartographic = Cartographic.fromCartesian(cartesian);
  return {
    longitude: CesiumMath.toDegrees(cartographic.longitude),
    latitude: CesiumMath.toDegrees(cartographic.latitude),
    height: cartographic.height,
  };
}

/** ECEF Cartesian3 → 普通对象 */
export function cartesianToEcef(cartesian: Cartesian3): ECEF {
  return { x: cartesian.x, y: cartesian.y, z: cartesian.z };
}

/** 普通对象 → ECEF Cartesian3 */
export function ecefToCartesian(ecef: ECEF, result?: Cartesian3): Cartesian3 {
  return Cartesian3.fromElements(ecef.x, ecef.y, ecef.z, result);
}

/** ECEF 点 → 以 origin 为原点的 ENU 坐标 */
export function ecefToEnu(origin: Cartesian3, point: Cartesian3, result?: Cartesian3): Cartesian3 {
  const frame = Transforms.eastNorthUpToFixedFrame(origin);
  const inverse = Matrix4.inverse(frame, new Matrix4());
  return Matrix4.multiplyByPoint(inverse, point, result ?? new Cartesian3());
}

/** ENU 点 → ECEF 坐标 */
export function enuToEcef(origin: Cartesian3, enu: Cartesian3, result?: Cartesian3): Cartesian3 {
  const frame = Transforms.eastNorthUpToFixedFrame(origin);
  return Matrix4.multiplyByPoint(frame, enu, result ?? new Cartesian3());
}

/**
 * ENU 向量 → Three 坐标：
 *   东 → +x，天 → +y，北 → -z（保持右手系，+Y 朝上）
 */
export function enuVectorToThree(
  east: number,
  north: number,
  up: number,
  result: Vector3 = new Vector3(),
): Vector3 {
  return result.set(east, up, -north);
}

/** Three 向量 → ENU Cartesian3 */
export function threeVectorToEnu(
  x: number,
  y: number,
  z: number,
  result: Cartesian3 = new Cartesian3(),
): Cartesian3 {
  return Cartesian3.fromElements(x, -z, y, result);
}

/** ENU 对象 → Three 向量 */
export function enuToThree(enu: ENU, result: Vector3 = new Vector3()): Vector3 {
  return enuVectorToThree(enu.east, enu.north, enu.up, result);
}
