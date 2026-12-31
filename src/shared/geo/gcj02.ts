import type { LonLat } from '../types/coords';

/**
 * WGS84 ↔ GCJ-02（"火星坐标系"）换算。
 *
 * 高德 / 腾讯 / 天地图（部分）用的都是 GCJ-02 瓦片，而 Cesium 与 GPS 走 WGS84：
 * 国内同一地点在两者之间会差 400~600 m，模型压在影像上就是"整体偏出去一块"。
 * 这里把偏移量算出来，供场景定位（贴影像）或反算（还原真实坐标）使用。
 */

/** 克拉索夫斯基椭球（GCJ-02 算法固定用这套参数） */
const A = 6378245.0;
const EE = 0.00669342162296594323;

/** 粗略判断是否在中国境内（境外不做偏移，也没有高德影像） */
export function isOutOfChina(point: LonLat): boolean {
  return (
    point.longitude < 73.66 ||
    point.longitude > 135.05 ||
    point.latitude < 3.86 ||
    point.latitude > 53.55
  );
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

/** 该点的 WGS84 → GCJ-02 经纬偏移量（度） */
export function wgs84ToGcj02Offset(point: LonLat): { lon: number; lat: number } {
  if (isOutOfChina(point)) return { lon: 0, lat: 0 };

  let dLat = transformLat(point.longitude - 105.0, point.latitude - 35.0);
  let dLon = transformLon(point.longitude - 105.0, point.latitude - 35.0);

  const radLat = (point.latitude / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);

  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * Math.PI);
  dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * Math.PI);

  return { lon: dLon, lat: dLat };
}

/**
 * 把 WGS84 坐标移到"影像坐标系"里。
 *
 * 影像（高德）是 GCJ-02 切瓦片，Cesium 把它铺在 WGS84 的经纬网格上，
 * 结果影像内容整体向东南偏。把场景定位到 GCJ-02 经纬度上，
 * 模型就落回影像里它自己的位置。境外坐标原样返回。
 */
export function toImageryCoords(point: LonLat): LonLat {
  const offset = wgs84ToGcj02Offset(point);
  if (offset.lon === 0 && offset.lat === 0) return point;
  return {
    longitude: point.longitude + offset.lon,
    latitude: point.latitude + offset.lat,
    height: point.height ?? 0,
  };
}
