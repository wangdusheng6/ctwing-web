import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Group,
  Line,
  LineBasicMaterial,
  PerspectiveCamera,
  Raycaster,
  SRGBColorSpace,
  ShaderLib,
  Scene,
  Sprite,
  SpriteMaterial,
  Vector2,
  Vector3,
} from 'three';
import {
  SEASONS,
  SUN_RADIUS_METERS,
  dayOfYearFromUtc,
  directionFromAngles,
  hourAngleDeg,
  hourAnglesForElevation,
  nearestSeason,
  noonElevationDeg,
  solarHoursFromHourAngle,
  sunAngles,
  sunEphemeris,
  sunriseHourAngleDeg,
  utcFromDayOfYear,
  wrapDegrees180,
  type SeasonKey,
  type SunSample,
} from '../shared/geo/solar';

const DEG = Math.PI / 180;

/**
 * 轨迹线挂在跟相机走的替身天穹上（米）：它只是画给人看的那条弧线，
 * 太阳本体不在这张天穹上，而是挂在真实日地距离上。
 */
const PATH_DISTANCE = 40_000;
/** 深度钉不到远平面时的退路：把太阳挪到替身距离上，只保证视直径真实 */
const PROXY_DISTANCE = PATH_DISTANCE;
/** 圆面贴图里，实心部分只占到半径的 93%：剩下的是抗锯齿边 */
const DISC_FILL = 0.93;
/** 圆面贴片的世界尺寸（米）：真实太阳直径按贴图实心比例反推 */
const DISC_WORLD_SIZE = (2 * SUN_RADIUS_METERS) / DISC_FILL;
/** 辉光贴片相对圆面的倍数：只是光晕，圆面本身严格是真实大小 */
const GLOW_SCALE = 2.2;
const GLOW_OPACITY = 0.42;
/** 日出日落过渡带：高度角在 ±6° 之间按系数插值成夜间系数 */
const HORIZON_DEG = 6;
/** 太阳低于这个高度角就藏起来：已经落到地平线以下，画出来只会压在地面上 */
const SUN_HIDE_DEG = 0.2;
/** 轨迹两端：太阳降到这个高度角就是"全黑" */
const NIGHT_FLOOR_DEG = -18;
/** 轨迹采样点数：越多，拖动时太阳走得越顺 */
const TRAJECTORY_SAMPLES = 361;
/** 指针离太阳多近算"抓住它"（度） */
const PICK_SUN_DEG = 7;
/** 指针离轨迹多近算"抓住轨迹"（度） */
const PICK_PATH_DEG = 3;
/** 拖动时指针离轨迹超过这个角度就不跟了（度） */
const DRAG_LIMIT_DEG = 45;
/** 自由运行时每隔多久重算一次星历并广播（毫秒）：太阳 1 秒只走 0.004°，4 Hz 足够顺 */
const APPLY_INTERVAL_MS = 250;
/** 赤纬漂移超过这个角度就重算轨迹（度）：真实速度下大约一个多小时才漂到 */
const TRAJECTORY_EPSILON_DEG = 0.02;
/** 精灵顶点着色器里投影那一行：把它后面的深度改成"贴在远平面上" */
const FAR_PLANE_LINE = 'gl_Position = projectionMatrix * mvPosition;';
/** 当前 three 版本的精灵着色器能不能钉深度（升级 three 后这里会先报警） */
const FAR_PLANE_SUPPORTED = ShaderLib.sprite.vertexShader.includes(FAR_PLANE_LINE);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** 用 canvas 画一张径向渐变贴图：太阳圆面与辉光都靠它拿到柔和的边缘 */
function makeRadialTexture(stops: ReadonlyArray<readonly [number, string]>): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [offset, color] of stops) gradient.addColorStop(offset, color);
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** 两个单位向量的夹角（度） */
function angleBetweenDeg(a: Vector3, b: Vector3): number {
  return Math.acos(clamp(a.dot(b), -1, 1)) / DEG;
}

/**
 * 把精灵的深度钉到远平面：太阳在真实距离（约 1.5 亿 km）上远超相机远裁剪面（1000 万 m），
 * 不钉就会被整块裁掉。钉到 z = w 之后它永远画在最远处，但仍然会被前面的建筑挡住。
 */
function pinToFarPlane(shader: { vertexShader: string }): void {
  if (!shader.vertexShader.includes(FAR_PLANE_LINE)) {
    console.warn('[sun] 精灵着色器与预期不符，太阳可能被远裁剪面裁掉');
    return;
  }
  shader.vertexShader = shader.vertexShader.replace(
    FAR_PLANE_LINE,
    `${FAR_PLANE_LINE}\n\tgl_Position.z = gl_Position.w;`,
  );
}

export interface SunState {
  /** 离当前日期最近的那个季节按钮 */
  season: SeasonKey;
  /** 场景时刻（UTC 毫秒）：太阳的位置、距离、大小全部由它决定 */
  utcMs: number;
  latitudeDeg: number;
  longitudeDeg: number;
  hourAngleDeg: number;
  /** 地方真太阳时（小时） */
  solarHours: number;
  azimuthDeg: number;
  elevationDeg: number;
  /** 太阳赤纬（度） */
  declinationDeg: number;
  /** 日地距离（米） */
  distanceMeters: number;
  /** 太阳视直径（度）：由真实半径与真实距离算出 */
  angularDiameterDeg: number;
  /** 夜间系数：0 白天，1 深夜 */
  nightFactor: number;
  isNight: boolean;
  /** 轨迹可拖动的时角范围（±，度） */
  hourAngleLimitDeg: number;
  /** 正午太阳高度角（度）：这条轨迹的最高点 */
  noonElevationDeg: number;
  /** 太阳是否挂在真实日地距离上（否则退到了替身距离，只有视直径是真实的） */
  atRealDistance: boolean;
}

export interface SunControllerOptions {
  scene: Scene;
  camera: PerspectiveCamera;
  canvas: HTMLCanvasElement;
  latitudeDeg: number;
  longitudeDeg: number;
  /** 把全局太阳的方向与高度角交给 Three 运行时：主光、轮廓光、阴影都跟着它走 */
  applySun: (direction: { x: number; y: number; z: number }, elevationDeg: number) => void;
  setNightFactor: (factor: number) => void;
  /** 把 Cesium 的时钟拨到同一时刻，让它的大气辉光落在同一个方向 */
  setClock?: (utcMs: number) => void;
  onChange?: (state: SunState, trajectory: readonly SunSample[]) => void;
  onNightChange?: (isNight: boolean) => void;
}

/**
 * 全局太阳：一颗按真实天文摆放的太阳，照亮所有站点。
 *
 * 真实：位置、距离、大小都由场景时刻的星历算出——太阳就挂在真实日地距离上
 * （约 1.496 亿 km），圆面是真实大小（视直径约 0.53°）。所以它在画面里只有一个小亮点，
 * 这才是真实太阳该有的样子；外圈那层柔和的光晕只是辉光，不算太阳本体。
 *
 * 时间：默认按真实速度自己走（1 秒 = 1 秒），场景时刻从"现在"开始。
 * 在画布上拖太阳、拖面板里的轨迹或高度角滑杆时，时间暂停在拖到的时刻；
 * 松手之后从那一刻继续按真实速度走。季节按钮只改日期（跳到夏至 / 春秋分 / 冬至那天），不改时刻。
 *
 * 昼夜只是高度角的结果：太阳落到地平线以下，天就黑下来。
 */
export class SunController {
  /** 轨迹线的替身天穹：跟着相机走、整体放大到 PATH_DISTANCE，子节点用单位方向摆放 */
  readonly skyGroup = new Group();
  /** 太阳节点：直接挂在真实日地距离上，子节点的尺寸单位就是米 */
  readonly sunGroup = new Group();

  private readonly camera: PerspectiveCamera;
  private readonly canvas: HTMLCanvasElement;
  private readonly applySun: SunControllerOptions['applySun'];
  private readonly setNightFactor: (factor: number) => void;
  private readonly setClock?: (utcMs: number) => void;
  private readonly onChange?: SunControllerOptions['onChange'];
  private readonly onNightChange?: (isNight: boolean) => void;

  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly sunMesh: Sprite;
  private readonly sunGlow: Sprite;
  private readonly pathLine: Line;
  private readonly sunMaterial: SpriteMaterial;
  private readonly glowMaterial: SpriteMaterial;
  private readonly pathMaterial: LineBasicMaterial;
  private readonly sunHighColor = new Color(0xfff3d6);
  private readonly sunLowColor = new Color(0xff9a4a);

  private latitudeDeg: number;
  private longitudeDeg: number;
  /** 场景时刻（UTC 毫秒） */
  private utcMs = Date.now();
  private hourAngleDeg = 0;
  private hourAngleLimitDeg = 180;
  private declinationDeg = 0;
  private distanceMeters = 0;
  private angularDiameterDeg = 0;
  private trajectory: SunSample[] = [];
  private trajectoryDeclinationDeg = 0;
  private trajectoryDirty = true;
  private readonly direction = new Vector3(0, 1, 0);
  private azimuthDeg = 0;
  private elevationDeg = 0;
  private nightFactor = 0;
  private lastNight = false;
  /** 画布上正抓着太阳 / 轨迹 */
  private dragging = false;
  /** 面板正拖着轨迹或滑杆：时间跟着停一下 */
  private manualHold = false;
  private lastFrameMs: number | null = null;
  private lastApplyMs = 0;
  private readonly depthPinned = FAR_PLANE_SUPPORTED;
  private disposed = false;

  /** 太阳落在取景框外时贴在画布边缘的指示徽标 */
  private readonly badge: HTMLDivElement;
  private readonly badgeDisc: HTMLSpanElement;
  private readonly badgeArrow: HTMLSpanElement;

  constructor(options: SunControllerOptions) {
    this.camera = options.camera;
    this.canvas = options.canvas;
    this.applySun = options.applySun;
    this.setNightFactor = options.setNightFactor;
    this.setClock = options.setClock;
    this.onChange = options.onChange;
    this.onNightChange = options.onNightChange;
    this.latitudeDeg = options.latitudeDeg;
    this.longitudeDeg = options.longitudeDeg;

    if (!this.depthPinned) {
      console.warn('[sun] 精灵着色器不支持把深度钉到远平面，太阳退回替身距离（视直径仍为真实值）');
    }

    // 太阳圆面与辉光都关掉雾与色调映射：它是天空里的光源，不该被场景雾吃掉。
    // 用朝向相机的贴片而不是球体：球体在无穷远就是一个硬边圆盘，辉光会糊成一块淡色圆饼。
    const discTexture = makeRadialTexture([
      [0, 'rgba(255,255,255,1)'],
      [0.72, 'rgba(255,255,255,1)'],
      [DISC_FILL, 'rgba(255,255,255,0.92)'],
      [1, 'rgba(255,255,255,0)'],
    ]);
    const glowTexture = makeRadialTexture([
      [0, 'rgba(255,255,255,0.9)'],
      [0.25, 'rgba(255,255,255,0.42)'],
      [0.6, 'rgba(255,255,255,0.11)'],
      [1, 'rgba(255,255,255,0)'],
    ]);

    this.sunMaterial = new SpriteMaterial({
      map: discTexture,
      color: 0xfff3d6,
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.sunMaterial.onBeforeCompile = pinToFarPlane;
    this.sunMesh = new Sprite(this.sunMaterial);
    this.sunMesh.renderOrder = 2;
    // 远在相机远裁剪面之外，包围球永远被判在视锥外：必须关掉视锥剔除
    this.sunMesh.frustumCulled = false;

    this.glowMaterial = new SpriteMaterial({
      map: glowTexture,
      color: 0xffc96a,
      transparent: true,
      opacity: GLOW_OPACITY,
      blending: AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.glowMaterial.onBeforeCompile = pinToFarPlane;
    this.sunGlow = new Sprite(this.glowMaterial);
    this.sunGlow.renderOrder = 1;
    this.sunGlow.frustumCulled = false;

    this.pathMaterial = new LineBasicMaterial({
      color: 0xffd9a0,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.pathLine = new Line(new BufferGeometry(), this.pathMaterial);
    this.pathLine.frustumCulled = false;

    this.skyGroup.add(this.pathLine);
    this.skyGroup.scale.setScalar(PATH_DISTANCE);
    this.sunGroup.add(this.sunGlow, this.sunMesh);
    options.scene.add(this.skyGroup, this.sunGroup);

    // 太阳常常落在取景框外（城堡视角是俯视，画面里根本没有天空）。
    // 没有指示的话用户只会觉得"太阳不见了"，所以在画布边缘贴一个指方向的徽标。
    this.badge = document.createElement('div');
    this.badge.style.cssText =
      'position:fixed;left:0;top:0;z-index:60;display:none;width:34px;height:34px;margin:-17px 0 0 -17px;' +
      'border-radius:50%;background:rgba(14,22,30,.78);border:1px solid rgba(255,255,255,.38);' +
      'box-shadow:0 2px 10px rgba(0,0,0,.35);pointer-events:none;';
    this.badgeDisc = document.createElement('span');
    this.badgeDisc.style.cssText =
      'position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;' +
      'background:radial-gradient(circle at 50% 50%,#fff8e2 0%,#ffd27a 55%,#f39a34 100%);' +
      'box-shadow:0 0 10px rgba(255,196,96,.85);';
    this.badgeArrow = document.createElement('span');
    this.badgeArrow.style.cssText =
      'position:absolute;left:50%;top:50%;width:0;height:0;margin:-5px 0 0 -5px;' +
      'border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:9px solid #fff;';
    this.badge.append(this.badgeArrow, this.badgeDisc);
    document.body.appendChild(this.badge);

    // 捕获阶段注册：抓住太阳的那一下要抢在 Cesium 的相机手势之前，否则会一边拖太阳一边转相机
    this.canvas.addEventListener('pointerdown', this.handlePointerDown, { capture: true });
    this.canvas.addEventListener('pointermove', this.handlePointerMove, { capture: true });
    this.canvas.addEventListener('pointerup', this.handlePointerUp, { capture: true });
    this.canvas.addEventListener('pointercancel', this.handlePointerUp, { capture: true });

    this.apply();
  }

  /** 当前太阳状态（只读快照） */
  getState(): SunState {
    return {
      season: nearestSeason(dayOfYearFromUtc(this.utcMs)),
      utcMs: this.utcMs,
      latitudeDeg: this.latitudeDeg,
      longitudeDeg: this.longitudeDeg,
      hourAngleDeg: this.hourAngleDeg,
      solarHours: solarHoursFromHourAngle(this.hourAngleDeg),
      azimuthDeg: this.azimuthDeg,
      elevationDeg: this.elevationDeg,
      declinationDeg: this.declinationDeg,
      distanceMeters: this.distanceMeters,
      angularDiameterDeg: this.angularDiameterDeg,
      nightFactor: this.nightFactor,
      isNight: this.nightFactor > 0.5,
      hourAngleLimitDeg: this.hourAngleLimitDeg,
      noonElevationDeg: noonElevationDeg(this.latitudeDeg, this.declinationDeg),
      atRealDistance: this.depthPinned,
    };
  }

  /** 轨迹采样点：时角从 -limit 到 +limit，覆盖白天与地平线以下的夜段 */
  getTrajectory(): readonly SunSample[] {
    return this.trajectory;
  }

  /** 当前是否处于黑夜 */
  isNight(): boolean {
    return this.nightFactor > 0.5;
  }

  /** 切换站点：同一个太阳、同一时刻，只是换了经纬度，轨迹跟着变 */
  setSite(latitudeDeg: number, longitudeDeg: number): void {
    if (latitudeDeg === this.latitudeDeg && longitudeDeg === this.longitudeDeg) return;
    this.latitudeDeg = latitudeDeg;
    this.longitudeDeg = longitudeDeg;
    this.trajectoryDirty = true;
    this.apply();
  }

  /** 把日期跳到某个季节那一天（夏至 / 春秋分 / 冬至），当天时刻不变 */
  setSeason(season: SeasonKey): void {
    const date = new Date(this.utcMs);
    const year = date.getUTCFullYear();
    const timeOfDayMs =
      this.utcMs - Date.UTC(year, date.getUTCMonth(), date.getUTCDate());
    this.utcMs = utcFromDayOfYear(year, SEASONS[season].dayOfYear, timeOfDayMs);
    this.apply();
  }

  /** 沿轨迹把太阳拖到某个时角（度，上午为负、下午为正）：反解出对应的时刻 */
  setHourAngle(deg: number): void {
    const target = clamp(deg, -this.hourAngleLimitDeg, this.hourAngleLimitDeg);
    // 时角每小时走 15.04°（恒星日），按 15°/h 反解时刻，迭代几次就收敛
    let utcMs = this.utcMs;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const ephemeris = sunEphemeris(utcMs);
      const current = hourAngleDeg(utcMs, this.longitudeDeg, ephemeris.rightAscensionDeg);
      const delta = wrapDegrees180(target - current);
      if (Math.abs(delta) < 1e-4) break;
      utcMs += (delta / 15) * 3_600_000;
    }
    if (utcMs === this.utcMs) return;
    this.utcMs = utcMs;
    this.apply();
  }

  /**
   * 直接给太阳高度角（度）：在当前轨迹上找对应的那一点。
   * 保持在上午还是下午不变；超出这条轨迹能到的高度时夹到轨迹的最高点或最暗处。
   */
  setElevationDeg(deg: number): void {
    const declination = this.declinationDeg;
    const target = clamp(
      deg,
      NIGHT_FLOOR_DEG,
      noonElevationDeg(this.latitudeDeg, declination),
    );
    const solved = hourAnglesForElevation(this.latitudeDeg, declination, target);
    if (!solved) return;
    this.setHourAngle(this.hourAngleDeg >= 0 ? solved.afternoon : solved.morning);
  }

  /** 面板正在拖轨迹 / 滑杆时把时间按住，松开后继续按真实速度走 */
  setManualHold(active: boolean): void {
    this.manualHold = active;
  }

  /**
   * 每帧调用：时间按真实速度往前推，天穹与太阳跟着相机走，并刷新画布边缘的指示徽标。
   * 太阳 1 秒只走 0.004°，所以星历与广播按 APPLY_INTERVAL_MS 节流，不必每帧重算。
   */
  update(): void {
    if (this.disposed) return;
    const now = performance.now();
    if (this.lastFrameMs !== null && !this.dragging && !this.manualHold) {
      // 真实速度：场景时刻跟着真实流逝的毫秒数走（1 秒 = 1 秒）
      this.utcMs += now - this.lastFrameMs;
    }
    this.lastFrameMs = now;

    if (now - this.lastApplyMs >= APPLY_INTERVAL_MS) this.apply();
    this.syncSky();
    this.updateBadge();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown, { capture: true });
    this.canvas.removeEventListener('pointermove', this.handlePointerMove, { capture: true });
    this.canvas.removeEventListener('pointerup', this.handlePointerUp, { capture: true });
    this.canvas.removeEventListener('pointercancel', this.handlePointerUp, { capture: true });
    this.skyGroup.removeFromParent();
    this.sunGroup.removeFromParent();
    this.sunMaterial.map?.dispose();
    this.glowMaterial.map?.dispose();
    this.pathLine.geometry.dispose();
    this.sunMaterial.dispose();
    this.glowMaterial.dispose();
    this.pathMaterial.dispose();
    this.badge.remove();
  }

  // ---------- 内部 ----------

  private readonly handlePointerDown = (event: PointerEvent): void => {
    const pointer = this.pointerDirection(event);
    if (!pointer) return;

    const onSun = angleBetweenDeg(pointer, this.direction) <= PICK_SUN_DEG;
    const nearest = this.nearestOnTrajectory(pointer);
    if (!onSun && nearest.distanceDeg > PICK_PATH_DEG) return;

    this.dragging = true;
    this.canvas.setPointerCapture(event.pointerId);
    // 抓住太阳之后这一下就不给相机了：拖太阳的时候画面不能跟着转
    event.stopImmediatePropagation();
    event.preventDefault();
    // 抓的是轨迹而不是太阳本体：先把太阳挪到抓的那一点上
    if (!onSun) this.setHourAngle(nearest.hourAngleDeg);
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    const pointer = this.pointerDirection(event);
    if (!pointer) return;
    const nearest = this.nearestOnTrajectory(pointer);
    if (nearest.distanceDeg > DRAG_LIMIT_DEG) return;
    this.setHourAngle(nearest.hourAngleDeg);
    event.preventDefault();
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragging = false;
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
  };

  /** 指针指向的天穹方向：太阳在无穷远，所以就是视线方向本身 */
  private pointerDirection(event: PointerEvent): Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.ndc.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return this.raycaster.ray.direction.clone().normalize();
  }

  /** 轨迹上离给定方向最近的采样点 */
  private nearestOnTrajectory(direction: Vector3): { hourAngleDeg: number; distanceDeg: number } {
    let best = 0;
    let bestDot = -Infinity;
    const sample = new Vector3();
    for (let index = 0; index < this.trajectory.length; index += 1) {
      const item = this.trajectory[index]!;
      const [x, y, z] = directionFromAngles(item.azimuthDeg, item.elevationDeg);
      const dot = sample.set(x, y, z).dot(direction);
      if (dot > bestDot) {
        bestDot = dot;
        best = index;
      }
    }
    return {
      hourAngleDeg: this.trajectory[best]?.hourAngleDeg ?? 0,
      distanceDeg: Math.acos(clamp(bestDot, -1, 1)) / DEG,
    };
  }

  /** 按纬度与当天赤纬重算轨迹：时角范围、采样点、天上那条弧线 */
  private rebuildTrajectory(declinationDeg: number): void {
    this.trajectoryDeclinationDeg = declinationDeg;
    this.trajectoryDirty = false;
    const sunrise = sunriseHourAngleDeg(this.latitudeDeg, declinationDeg);
    const night = hourAnglesForElevation(this.latitudeDeg, declinationDeg, NIGHT_FLOOR_DEG);
    // 轨迹一直画到"全黑"为止，所以拖到头就是深夜，而不是卡在日落那一刻
    const limit = night ? Math.max(sunrise, Math.min(180, Math.abs(night.afternoon))) : 180;
    this.hourAngleLimitDeg = limit;

    const samples: SunSample[] = [];
    for (let index = 0; index < TRAJECTORY_SAMPLES; index += 1) {
      const hourAngle = -limit + (2 * limit * index) / (TRAJECTORY_SAMPLES - 1);
      samples.push({
        hourAngleDeg: hourAngle,
        ...sunAngles(this.latitudeDeg, declinationDeg, hourAngle),
      });
    }
    this.trajectory = samples;

    // 天上只画地平线以上那一段：地平线以下的部分在地下，画出来只会压在地面上
    const above = samples.filter((item) => item.elevationDeg >= 0);
    const source = above.length >= 2 ? above : samples;
    const positions = new Float32Array(source.length * 3);
    source.forEach((item, index) => {
      const [x, y, z] = directionFromAngles(item.azimuthDeg, item.elevationDeg);
      positions[index * 3] = x;
      positions[index * 3 + 1] = y;
      positions[index * 3 + 2] = z;
    });

    this.pathLine.geometry.dispose();
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    this.pathLine.geometry = geometry;
  }

  /**
   * 按场景时刻的星历摆放太阳，并由高度角换算夜间系数。
   * 太阳的位置（赤经 / 赤纬 / 日地距离）全部来自这一刻的星历，不做任何"看起来像"的近似。
   */
  private apply(): void {
    this.lastApplyMs = performance.now();

    const ephemeris = sunEphemeris(this.utcMs);
    this.declinationDeg = ephemeris.declinationDeg;
    this.distanceMeters = ephemeris.distanceMeters;
    this.angularDiameterDeg = ephemeris.angularDiameterDeg;
    this.hourAngleDeg = hourAngleDeg(
      this.utcMs,
      this.longitudeDeg,
      ephemeris.rightAscensionDeg,
    );

    if (
      this.trajectoryDirty ||
      Math.abs(ephemeris.declinationDeg - this.trajectoryDeclinationDeg) >
        TRAJECTORY_EPSILON_DEG
    ) {
      this.rebuildTrajectory(ephemeris.declinationDeg);
    }

    const angles = sunAngles(
      this.latitudeDeg,
      ephemeris.declinationDeg,
      this.hourAngleDeg,
    );
    this.azimuthDeg = angles.azimuthDeg;
    this.elevationDeg = angles.elevationDeg;
    const [x, y, z] = directionFromAngles(angles.azimuthDeg, angles.elevationDeg);
    this.direction.set(x, y, z);

    const nightFactor = clamp01((HORIZON_DEG - this.elevationDeg) / (2 * HORIZON_DEG));
    this.nightFactor = nightFactor;

    // 贴近地平线时淡出、偏橙；升高后变成亮白
    const visible = this.elevationDeg > SUN_HIDE_DEG;
    const fade = clamp01((this.elevationDeg - SUN_HIDE_DEG) / 4);
    const warm = clamp01(this.elevationDeg / 20);
    this.sunMesh.visible = visible;
    this.sunGlow.visible = visible;
    this.sunMaterial.opacity = fade;
    this.sunMaterial.color.copy(this.sunLowColor).lerp(this.sunHighColor, warm);
    this.glowMaterial.opacity = GLOW_OPACITY * fade;
    this.pathMaterial.opacity = 0.6 - 0.3 * nightFactor;

    this.applySun(this.direction, this.elevationDeg);
    this.setNightFactor(nightFactor);
    this.setClock?.(this.utcMs);
    this.onChange?.(this.getState(), this.trajectory);

    const night = nightFactor > 0.5;
    if (night !== this.lastNight) {
      this.lastNight = night;
      this.onNightChange?.(night);
    }
  }

  /** 天穹与太阳跟着相机走：太阳节点摆在"相机 + 真实距离 × 方向"上 */
  private syncSky(): void {
    this.skyGroup.position.copy(this.camera.position);
    this.skyGroup.updateMatrixWorld(true);

    const distance = this.depthPinned ? this.distanceMeters : PROXY_DISTANCE;
    this.sunGroup.position
      .copy(this.camera.position)
      .addScaledVector(this.direction, distance);
    // 真实距离上贴片就是真实尺寸；退到替身距离时按比例缩小，保证视直径不变
    const size = this.depthPinned
      ? DISC_WORLD_SIZE
      : (DISC_WORLD_SIZE * PROXY_DISTANCE) / Math.max(1, this.distanceMeters);
    this.sunMesh.scale.setScalar(size);
    this.sunGlow.scale.setScalar(size * GLOW_SCALE);
    this.sunGroup.updateMatrixWorld(true);
  }

  /** 太阳在取景框外时，把徽标贴到画布边缘并让箭头指向它；进了画面就收起 */
  private updateBadge(): void {
    const camera = this.camera;
    const world = this.camera.position
      .clone()
      .addScaledVector(this.direction, Math.max(1, this.distanceMeters));
    const local = world.clone().applyMatrix4(camera.matrixWorldInverse);
    const behind = local.z > 0;
    const ndc = world.clone().project(camera);
    let x = ndc.x;
    let y = ndc.y;
    // 相机背后的点做透视除法时符号会翻转，这里翻回来再判断方位
    if (behind) {
      x = -x;
      y = -y;
      if (Math.hypot(x, y) < 1e-3) {
        x = 0;
        y = -1;
      }
    }
    const inside = !behind && Math.abs(x) <= 0.94 && Math.abs(y) <= 0.9;
    if (inside) {
      if (this.badge.style.display !== 'none') this.badge.style.display = 'none';
      return;
    }

    const k = Math.min(0.9 / Math.max(Math.abs(x), 1e-6), 0.86 / Math.max(Math.abs(y), 1e-6));
    const cx = x * k;
    const cy = y * k;
    const rect = this.canvas.getBoundingClientRect();
    const px = rect.left + (cx * 0.5 + 0.5) * rect.width;
    const py = rect.top + (0.5 - cy * 0.5) * rect.height;
    this.badge.style.display = 'block';
    this.badge.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
    // 箭头初始朝上；CSS 里顺时针为正，朝向 = 屏幕方向的 (x, y)，y 轴朝上取自 NDC
    this.badgeArrow.style.transform = `rotate(${Math.atan2(x, y).toFixed(3)}rad) translateY(-23px)`;
    // 太阳落到地平线以下时把圆面压灰：它还在，只是不在天上
    const tone = this.nightFactor > 0.5 ? 'grayscale(1) brightness(0.7)' : 'none';
    if (this.badgeDisc.style.filter !== tone) this.badgeDisc.style.filter = tone;
  }
}
