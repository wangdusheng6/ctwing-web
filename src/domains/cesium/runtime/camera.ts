import {
  Cartesian3,
  Cartographic,
  Ellipsoid,
  HeadingPitchRange,
  Math as CesiumMath,
  Matrix4,
  type Camera,
} from 'cesium';
import type { LonLat } from '../../../shared/types/coords';

/** 直接设置相机视点（跳转） */
export function setView(
  camera: Camera,
  lonLat: LonLat,
  height: number,
  headingDeg = 0,
  pitchDeg = -45,
  rollDeg = 0,
): void {
  camera.setView({
    destination: Cartesian3.fromDegrees(lonLat.longitude, lonLat.latitude, height),
    orientation: {
      heading: CesiumMath.toRadians(headingDeg),
      pitch: CesiumMath.toRadians(pitchDeg),
      roll: CesiumMath.toRadians(rollDeg),
    },
  });
}

/** 平滑飞行到指定视点 */
export function flyTo(
  camera: Camera,
  lonLat: LonLat,
  height: number,
  headingDeg = 0,
  pitchDeg = -45,
): void {
  camera.flyTo({
    destination: Cartesian3.fromDegrees(lonLat.longitude, lonLat.latitude, height),
    orientation: {
      heading: CesiumMath.toRadians(headingDeg),
      pitch: CesiumMath.toRadians(pitchDeg),
      roll: 0,
    },
  });
}

/** 读取当前相机对应的经纬高 */
export function getCurrentLonLat(camera: Camera): LonLat {
  const cartographic = Cartographic.fromCartesian(camera.positionWC);
  return {
    longitude: CesiumMath.toDegrees(cartographic.longitude),
    latitude: CesiumMath.toDegrees(cartographic.latitude),
    height: cartographic.height,
  };
}

/**
 * 让相机围绕目标点取景：
 * 以目标点为球心，按朝向 / 俯仰 / 距离放置相机，然后回到世界坐标系（保留当前姿态，仍可自由交互）。
 */
export function lookAtView(
  camera: Camera,
  lonLat: LonLat,
  targetHeight: number,
  headingDeg = 0,
  pitchDeg = -32,
  range = 210,
): void {
  const target = Cartesian3.fromDegrees(lonLat.longitude, lonLat.latitude, targetHeight);
  camera.lookAt(
    target,
    new HeadingPitchRange(
      CesiumMath.toRadians(headingDeg),
      CesiumMath.toRadians(pitchDeg),
      range,
    ),
  );
  camera.lookAtTransform(Matrix4.IDENTITY);
}

/** 沿视线推拉：factor > 1 拉近，步长随当前高度缩放，远近手感一致 */
export function zoomBy(camera: Camera, factor: number): void {
  const step = Math.min(Math.max(camera.positionCartographic.height * Math.abs(factor - 1), 1), 5_000_000);
  if (factor > 1) camera.zoomIn(step);
  else camera.zoomOut(step);
}

/**
 * 按屏幕位移平移视域：像素换成米，随高度缩放。
 *
 * 不能直接用 moveUp —— 相机 up 轴带着俯角分量，往上挪会连带升高，
 * 双指滑动就变成"一边平移一边拉远"。这里把 up 投到水平面上再位移，高度保持不变。
 *
 * 方向：镜头跟手指走（手指往右 → 相机往右 → 画面往左）。
 * 触屏双指拖动和触控板双指滑动都走这一个入口，两个入口的方向永远一致。
 */
export function panByPixels(camera: Camera, deltaX: number, deltaY: number): void {
  if (!deltaX && !deltaY) return;

  // 每像素换成多少米：跟着相机离地高度走。
  // 下限不能定太高——内景机位只有 3 m 多高，原来按 0.2 m/px 算，
  // 滚一格就是 20 m，两指一划人就从车间里划到厂房外了。
  const metersPerPixel = Math.max(0.005, camera.positionCartographic.height * 0.0016);
  const normal = Ellipsoid.WGS84.geodeticSurfaceNormal(camera.positionWC, new Cartesian3());
  const right = Cartesian3.normalize(camera.rightWC, new Cartesian3());
  const up = Cartesian3.normalize(camera.upWC, new Cartesian3());
  const upFlat = Cartesian3.normalize(
    Cartesian3.subtract(
      up,
      Cartesian3.multiplyByScalar(normal, Cartesian3.dot(up, normal), new Cartesian3()),
      new Cartesian3(),
    ),
    new Cartesian3(),
  );

  const offset = new Cartesian3();
  // 镜头跟着手指走：手指往右，相机往右，画面就往左；手指往自己拉，相机后退，画面向前
  Cartesian3.add(
    offset,
    Cartesian3.multiplyByScalar(right, deltaX * metersPerPixel, new Cartesian3()),
    offset,
  );
  Cartesian3.add(
    offset,
    Cartesian3.multiplyByScalar(upFlat, -deltaY * metersPerPixel, new Cartesian3()),
    offset,
  );
  camera.position = Cartesian3.add(camera.position, offset, new Cartesian3());
}

/** 俯仰角的可用区间（度）：贴近水平会看到地平线缝，顶到正下方会翻转 */
const PITCH_RANGE: readonly [number, number] = [-85, -8];

/** 绕行时的可选约束：最近距离、俯仰区间（内景取景的俯仰要比地球视角更平） */
export interface OrbitOptions {
  /** 相机到目标点的最近距离（米），默认 20：地球视角下别把镜头戳进地里 */
  minRange?: number;
  /** 俯仰角的可用区间（度），默认 PITCH_RANGE */
  pitchRange?: readonly [number, number];
}

/**
 * 以目标点为轴绕行：保持当前距离，只改朝向 / 俯仰。
 * 给 Shift+滚轮（绕行）和 Alt+滚轮（俯仰）用，不打断用户当前的远近。
 *
 * 只转朝向（deltaPitchDeg 为 0）时俯仰角原样保留，不做夹取——
 * 否则内景取景那种 −5° 的平视会被夹到 −8°，画面无端抬起来。
 */
export function orbitAround(
  camera: Camera,
  lonLat: LonLat,
  targetHeight: number,
  deltaHeadingDeg: number,
  deltaPitchDeg: number,
  options: OrbitOptions = {},
): void {
  const target = Cartesian3.fromDegrees(lonLat.longitude, lonLat.latitude, targetHeight);
  const minRange = options.minRange ?? 20;
  const [pitchMin, pitchMax] = options.pitchRange ?? PITCH_RANGE;
  const range = Math.max(minRange, Cartesian3.distance(camera.positionWC, target));
  const heading = CesiumMath.toDegrees(camera.heading) + deltaHeadingDeg;
  const currentPitch = CesiumMath.toDegrees(camera.pitch);
  const pitch = deltaPitchDeg
    ? Math.min(pitchMax, Math.max(pitchMin, currentPitch + deltaPitchDeg))
    : currentPitch;

  camera.lookAt(
    target,
    new HeadingPitchRange(
      CesiumMath.toRadians(heading),
      CesiumMath.toRadians(pitch),
      range,
    ),
  );
  camera.lookAtTransform(Matrix4.IDENTITY);
}
