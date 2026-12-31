/**
 * 太阳位置的天文计算：太阳在哪里、多远、多大，全部由时刻与经纬度决定。
 *
 * 约定：
 * - 时角 H = 地方恒星时 − 太阳赤经，上午为负、下午为正
 * - 方位角自北顺时针：0° 北、90° 东、180° 南、270° 西
 * - 高度角以地平线为 0°，负值在地平线以下
 * - 时刻一律是 UTC 毫秒时间戳
 *
 * 精度：Meeus《天文算法》第 25 章的低精度公式，方向误差约 0.01°，
 * 日地距离误差小于 1e-4 天文单位；不含大气折射与视差（合计不到 0.6°）。
 */

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** 天文单位（米） */
export const AU_METERS = 149_597_870_700;
/** 太阳半径（米）：IAU 标称值 695 700 km */
export const SUN_RADIUS_METERS = 695_700_000;

export type SeasonKey = 'summer' | 'equinox' | 'winter';

export interface Season {
  label: string;
  /** 一年里的第几天：季节按钮跳到这一天，轨迹高低由当天真实赤纬决定 */
  dayOfYear: number;
}

/** 三个季节按钮对应的日期 */
export const SEASONS: Record<SeasonKey, Season> = {
  summer: { label: '夏至', dayOfYear: 172 },
  equinox: { label: '春秋分', dayOfYear: 80 },
  winter: { label: '冬至', dayOfYear: 355 },
};

export const SEASON_KEYS: readonly SeasonKey[] = ['summer', 'equinox', 'winter'];

export interface SunAngles {
  azimuthDeg: number;
  elevationDeg: number;
}

/** 轨迹上的一个采样点 */
export interface SunSample extends SunAngles {
  hourAngleDeg: number;
}

/** 某一时刻太阳的视位置（地心） */
export interface SunEphemeris {
  /** 太阳赤经（度） */
  rightAscensionDeg: number;
  /** 太阳赤纬（度） */
  declinationDeg: number;
  /** 日地距离（天文单位） */
  distanceAu: number;
  /** 日地距离（米） */
  distanceMeters: number;
  /** 太阳视直径（度）：由真实半径与真实距离算出，近地点约 0.54°、远地点约 0.52° */
  angularDiameterDeg: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalize360(deg: number): number {
  const value = deg % 360;
  return value < 0 ? value + 360 : value;
}

/** 把角度折到 (-180, 180] */
export function wrapDegrees180(deg: number): number {
  const value = normalize360(deg);
  return value > 180 ? value - 360 : value;
}

/** 儒略日（UT） */
function julianDay(utcMs: number): number {
  return utcMs / 86_400_000 + 2_440_587.5;
}

/**
 * 太阳的视位置（地心）：平黄经 → 中心差 → 真黄经 → 视黄经（含光行差与章动），
 * 再由黄赤交角换算成赤经 / 赤纬；日地距离用椭圆轨道方程。
 */
export function sunEphemeris(utcMs: number): SunEphemeris {
  const jd = julianDay(utcMs);
  const t = (jd - 2_451_545.0) / 36_525;

  const meanLongitude = normalize360(280.46646 + t * (36_000.76983 + 0.0003032 * t));
  const meanAnomaly = normalize360(357.52911 + t * (35_999.05029 - 0.0001537 * t));
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);

  const anomaly = meanAnomaly * DEG;
  const equationOfCenter =
    Math.sin(anomaly) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * anomaly) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * anomaly) * 0.000289;
  const trueLongitude = meanLongitude + equationOfCenter;
  const trueAnomaly = (meanAnomaly + equationOfCenter) * DEG;

  const omega = (125.04 - 1934.136 * t) * DEG;
  const apparentLongitude = (trueLongitude - 0.00569 - 0.00478 * Math.sin(omega)) * DEG;
  const meanObliquity =
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = (meanObliquity + 0.00256 * Math.cos(omega)) * DEG;

  const declinationDeg = Math.asin(Math.sin(obliquity) * Math.sin(apparentLongitude)) * RAD;
  const rightAscensionDeg = normalize360(
    Math.atan2(
      Math.cos(obliquity) * Math.sin(apparentLongitude),
      Math.cos(apparentLongitude),
    ) * RAD,
  );

  const distanceAu =
    (1.000001018 * (1 - eccentricity * eccentricity)) /
    (1 + eccentricity * Math.cos(trueAnomaly));
  const distanceMeters = distanceAu * AU_METERS;
  const angularDiameterDeg = 2 * Math.asin(SUN_RADIUS_METERS / distanceMeters) * RAD;

  return {
    rightAscensionDeg,
    declinationDeg,
    distanceAu,
    distanceMeters,
    angularDiameterDeg,
  };
}

/** 格林尼治平恒星时（度） */
export function greenwichMeanSiderealTimeDeg(utcMs: number): number {
  const days = julianDay(utcMs) - 2_451_545.0;
  const t = days / 36_525;
  return normalize360(
    280.46061837 +
      360.98564736629 * days +
      0.000387933 * t * t -
      (t * t * t) / 38_710_000,
  );
}

/** 地方时角（度）：-180..180，上午为负、下午为正 */
export function hourAngleDeg(
  utcMs: number,
  longitudeDeg: number,
  rightAscensionDeg: number,
): number {
  const localSidereal = greenwichMeanSiderealTimeDeg(utcMs) + longitudeDeg;
  return wrapDegrees180(localSidereal - rightAscensionDeg);
}

/** 给定纬度、赤纬、时角，算太阳的方位角与高度角 */
export function sunAngles(
  latitudeDeg: number,
  declinationDeg: number,
  hourAngleDegValue: number,
): SunAngles {
  const lat = latitudeDeg * DEG;
  const dec = declinationDeg * DEG;
  const hour = hourAngleDegValue * DEG;

  const sinElevation =
    Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hour);
  const elevation = Math.asin(clamp(sinElevation, -1, 1));

  // 水平面内的两个分量：东向与北向
  const east = -Math.cos(dec) * Math.sin(hour);
  const north = Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.sin(lat) * Math.cos(hour);
  let azimuth = Math.atan2(east, north) * RAD;
  if (azimuth < 0) azimuth += 360;

  return { azimuthDeg: azimuth, elevationDeg: elevation * RAD };
}

/** 方位角 / 高度角 → Three 场景方向（东 → +x，天 → +y，北 → -z） */
export function directionFromAngles(
  azimuthDeg: number,
  elevationDeg: number,
): [number, number, number] {
  const azimuth = azimuthDeg * DEG;
  const elevation = elevationDeg * DEG;
  const horizontal = Math.cos(elevation);
  return [horizontal * Math.sin(azimuth), Math.sin(elevation), -horizontal * Math.cos(azimuth)];
}

/** 正午太阳高度角（度）：这条轨迹的最高点 */
export function noonElevationDeg(latitudeDeg: number, declinationDeg: number): number {
  return 90 - Math.abs(latitudeDeg - declinationDeg);
}

/** 太阳高度角为 0 时的时角（度，恒为正）：日出在 -H，日落在 +H */
export function sunriseHourAngleDeg(latitudeDeg: number, declinationDeg: number): number {
  const cosHour = -Math.tan(latitudeDeg * DEG) * Math.tan(declinationDeg * DEG);
  return Math.acos(clamp(cosHour, -1, 1)) * RAD;
}

/**
 * 反解时角：给定高度角，返回上午 / 下午两个解。
 * 这一天到不了这个高度角时返回 null。
 */
export function hourAnglesForElevation(
  latitudeDeg: number,
  declinationDeg: number,
  elevationDeg: number,
): { morning: number; afternoon: number } | null {
  const lat = latitudeDeg * DEG;
  const dec = declinationDeg * DEG;
  const denominator = Math.cos(lat) * Math.cos(dec);
  if (Math.abs(denominator) < 1e-6) return null;

  const cosHour =
    (Math.sin(elevationDeg * DEG) - Math.sin(lat) * Math.sin(dec)) / denominator;
  // 正午高度角正好落在 cos = 1 上，浮点误差会把它推到 1 上面一点点：
  // 留一点容差再夹住，否则"拖到轨迹最高点"会被当成"这一天到不了这个高度"
  if (cosHour > 1 + 1e-9 || cosHour < -1 - 1e-9) return null;

  const hour = Math.acos(clamp(cosHour, -1, 1)) * RAD;
  return { morning: -hour, afternoon: hour };
}

/** 时角（度）→ 地方真太阳时（小时） */
export function solarHoursFromHourAngle(hourAngleDegValue: number): number {
  return 12 + hourAngleDegValue / 15;
}

/** UTC 时间戳 → 一年里的第几天（1..366） */
export function dayOfYearFromUtc(utcMs: number): number {
  const date = new Date(utcMs);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.floor((utcMs - yearStart) / 86_400_000) + 1;
}

/** 某一年里的第几天 + 当天已过去的毫秒数 → UTC 时间戳 */
export function utcFromDayOfYear(
  year: number,
  dayOfYear: number,
  timeOfDayMs: number,
): number {
  return Date.UTC(year, 0, 1) + (dayOfYear - 1) * 86_400_000 + timeOfDayMs;
}

/** 离给定日期最近的那个季节按钮（用于高亮） */
export function nearestSeason(dayOfYear: number): SeasonKey {
  let best: SeasonKey = 'summer';
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const key of SEASON_KEYS) {
    const raw = Math.abs(dayOfYear - SEASONS[key].dayOfYear);
    const distance = Math.min(raw, 365 - raw);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = key;
    }
  }
  return best;
}

/** 方位角 → 八方位中文 */
export function compassLabel(azimuthDeg: number): string {
  const names = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const normalized = ((azimuthDeg % 360) + 360) % 360;
  return names[Math.round(normalized / 45) % 8]!;
}
