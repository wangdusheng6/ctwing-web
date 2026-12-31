import {
  ACESFilmicToneMapping,
  AmbientLight,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PCFSoftShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
  type Texture,
  type WebGLRendererParameters,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/** 场景光照氛围：城堡用暖色夕阳，城市节点用白昼天光，通服大厦用深色"孪生底图" */
export type SceneMood = 'sunset' | 'daylight' | 'twin' | 'home';

export interface ThreeRuntimeOptions {
  /** 渲染器参数（由融合层注入共享画布与上下文） */
  renderer: WebGLRendererParameters;
  fov?: number;
  near?: number;
  far?: number;
}

export interface ThreeRuntime {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  /** 切换光照 / 雾 / 曝光 / 环境反射强度 */
  applyMood(mood: SceneMood): void;
  /** 全局太阳：方向（Three 场景坐标单位向量）与高度角（度）。主光、轮廓光与阴影都跟着它走 */
  setSun(direction: { x: number; y: number; z: number }, elevationDeg: number): void;
  /** 夜间系数 0（白天）→ 1（深夜），在当前氛围基调上叠加夜景压暗 */
  setNightFactor(factor: number): void;
  /** 当前夜间系数 */
  getNightFactor(): number;
  /** 把阴影相机收拢到当前站点模型的尺度上（半径，单位 m） */
  setShadowExtent(halfExtent: number): void;
  render(): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  dispose(): void;
}

interface MoodPreset {
  exposure: number;
  ambient: { color: number; intensity: number };
  hemisphere: { sky: number; ground: number; intensity: number };
  /** 主光就是全局太阳：颜色与强度按氛围给，方向由太阳控制器决定 */
  sun: { color: number; intensity: number };
  rim: { color: number; intensity: number };
  fog: { color: number; near: number; far: number } | null;
  /** 环境贴图强度：给玻璃幕墙一点反射，同时不让白色体块发灰 */
  environment: number;
}

/**
 * 主光距离。只决定方向，但必须离模型足够远：
 * 阴影相机架在光源位置上，光源埋进山体里面会让整座模型都判定为"被遮挡"而全黑。
 */
const SUN_DISTANCE = 3000;

/** 夜景叠加用的深夜色调 */
const NIGHT_AMBIENT = new Color(0x0b1626);
const NIGHT_HEMIS_SKY = new Color(0x16243a);
const NIGHT_HEMIS_GROUND = new Color(0x0a0d12);
const NIGHT_FOG = new Color(0x0d1622);

const MOODS: Record<SceneMood, MoodPreset> = {  sunset: {
    exposure: 1.12,
    ambient: { color: 0x91a8c2, intensity: 0.42 },
    hemisphere: { sky: 0xa8c4e8, ground: 0x314126, intensity: 0.85 },
    sun: { color: 0xffdfb0, intensity: 2.35 },
    rim: { color: 0x8fb5df, intensity: 0.72 },
    fog: { color: 0x718595, near: 300, far: 1350 },
    environment: 0.28,
  },
  daylight: {
    // 城市片区尺度约 1.2 km：光照抬高、雾几乎不介入，只留远处淡淡的空气感
    exposure: 1.05,
    ambient: { color: 0xc7d7e8, intensity: 0.34 },
    hemisphere: { sky: 0xc2d9f4, ground: 0x4c535b, intensity: 0.95 },
    sun: { color: 0xfff3dd, intensity: 3.0 },
    rim: { color: 0xa8c6ea, intensity: 0.5 },
    fog: { color: 0xdae6f0, near: 2600, far: 9000 },
    environment: 0.5,
  },
  home: {
    // 剖面娃娃屋：没有屋顶，阳光直接落到室内，需要更高的环境光把背光面托起来
    exposure: 1.08,
    ambient: { color: 0xd9d0c0, intensity: 0.58 },
    hemisphere: { sky: 0xdcd3c4, ground: 0x4b4138, intensity: 1.05 },
    sun: { color: 0xfff1da, intensity: 2.7 },
    rim: { color: 0xbdd0e6, intensity: 0.62 },
    fog: null,
    environment: 0.45,
  },
  twin: {
    // 通服大厦这类示意模型走深色底图：体块压暗、路网与主楼发光，对比才出得来
    exposure: 0.95,
    ambient: { color: 0xc7d7e8, intensity: 0.12 },
    hemisphere: { sky: 0xa9c8f0, ground: 0x2b323b, intensity: 0.42 },
    sun: { color: 0xfff3dd, intensity: 3.0 },
    rim: { color: 0x8fbdea, intensity: 0.6 },
    fog: null,
    environment: 0.15,
  },
};

export function createThreeRuntime(options: ThreeRuntimeOptions): ThreeRuntime {
  const renderer = new WebGLRenderer(options.renderer);
  // 共享画布：Cesium 先画底图，Three 只叠加模型，所以颜色**不能**清。
  // 但 three 的阴影 pass 靠 renderer.clear() 清自己的深度缓冲，而 clear() 走的是 autoClear* 这三个开关：
  // autoClear 留在 false，阴影贴图的深度就永远不清，几帧之后整座模型都判定成"被遮挡"、吃不到太阳——
  // 表现就是墙面一片冷灰、屋顶发黑。这里只关颜色清理，保留深度清理。
  renderer.autoClear = true;
  // 设备层要“掀开屋顶”看楼里那一层，靠材质上的裁剪平面实现，必须打开局部裁剪
  renderer.localClippingEnabled = true;
  renderer.autoClearColor = false;
  renderer.autoClearDepth = true;
  renderer.autoClearStencil = false;
  renderer.setClearColor(new Color(0x000000), 0);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  // 片区模型体块相互遮挡，软阴影是他们"站稳在地面上"的关键
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;

  const scene = new Scene();
  scene.background = null;
  const fog = new Fog(0x718595, 300, 1350);
  scene.fog = fog;

  const camera = new PerspectiveCamera(
    options.fov ?? 60,
    1,
    options.near ?? 0.1,
    options.far ?? 10_000_000,
  );
  camera.up.set(0, 1, 0);

  const ambient = new AmbientLight(0x91a8c2, 0.42);
  const hemisphere = new HemisphereLight(0xa8c4e8, 0x314126, 0.85);
  const sun = new DirectionalLight(0xffdfb0, 2.35);
  sun.position.set(-900, 1400, 800);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 6000;

  /**
   * 阴影相机必须贴着当前站点模型。
   *
   * 原来固定 ±1800 m：贴图 2048 时一个纹素 1.76 m，比城堡的墙厚还大，
   * 于是后墙的影子会被投到前墙、屋檐的影子投到塔身，
   * 看上去就像"后面的墙盖住了前面的墙、屋顶盖住了墙"——不是几何层级错，是阴影贴图分辨率不够。
   * 收拢到模型半径并把贴图提到 4096 之后，纹素落到 0.2 m 量级，这种错位才消失。
   */
  function setShadowExtent(halfExtent: number): void {
    const half = Math.min(2000, Math.max(20, halfExtent));
    const shadowCamera = sun.shadow.camera;
    shadowCamera.left = -half;
    shadowCamera.right = half;
    shadowCamera.top = half;
    shadowCamera.bottom = -half;
    shadowCamera.updateProjectionMatrix();
    // 偏移量跟着纹素走：纹素变小了还留着 0.8 m 的 normalBias 会直接把接触阴影推离几何体
    const texel = (2 * half) / sun.shadow.mapSize.x;
    sun.shadow.bias = -0.0002;
    sun.shadow.normalBias = texel * 1.5;
    sun.shadow.needsUpdate = true;
  }
  setShadowExtent(1800);

  const rim = new DirectionalLight(0x8fb5df, 0.72);
  rim.position.set(70, 80, -90);
  scene.add(ambient, hemisphere, sun, rim);

  // 环境贴图：给玻璃 / 金属面一点柔和反射，避免"塑料块"观感。
  // 共用 Cesium 上下文时预滤波有失败的可能，失败就只靠灯光，不让整页起不来。
  let environment: Texture | null = null;
  try {
    const pmrem = new PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    environment = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
  } catch (error) {
    console.warn('[three] 环境贴图生成失败，退回纯灯光照明', error);
  }
  scene.environment = environment;
  scene.environmentIntensity = MOODS.sunset.environment;

  /** 当前氛围基调，昼夜叠加在它之上做插值，切站点后不丢失夜景状态 */
  let activePreset: MoodPreset = MOODS.sunset;
  /** 夜间系数：0 白天，1 深夜 */
  let nightFactor = 0;
  const nightAmbient = new Color();
  const nightSky = new Color();
  const nightGround = new Color();
  const nightFog = new Color();

  // ---------- 全局太阳 ----------
  //
  // 主光就是天上那一颗太阳：方向由太阳控制器给，这里只负责把方向翻译成灯光。
  // 太阳落到地平线时主光熄火（-1° 以下强度为 0），之后换成月光；
  // 两段在 0 强度处交接，所以方向切换不会跳。
  /** 太阳方向（Three 场景坐标，单位向量） */
  const sunDirection = new Vector3(-0.52, 0.78, 0.4).normalize();
  /** 太阳高度角（度） */
  let sunElevationDeg = 50;
  /** 月光方向：太阳下去之后由它接手，位置固定 */
  const MOON_DIRECTION = new Vector3(0.42, 0.62, -0.66).normalize();
  const LOW_SUN_COLOR = new Color(0xff9a52);
  const MOON_COLOR = new Color(0x9db8e0);
  const lightDirection = new Vector3();
  const rimDirection = new Vector3();

  function applySun(): void {
    const preset = activePreset;
    const elevation = sunElevationDeg;
    const dayVisibility = Math.min(1, Math.max(0, (elevation + 1) / 6));
    const moonVisibility = Math.min(1, Math.max(0, (-elevation - 1) / 6));
    // 太阳越低越橙、越弱；升到 22° 以上就是氛围预设里的正午色
    const warm = Math.min(1, Math.max(0, elevation / 22));

    if (dayVisibility > 0) {
      lightDirection.copy(sunDirection);
      // 仰角压到不低于 4°：再低，阴影相机几乎贴着地面扫，阴影贴图全是拉伸条纹
      const minY = Math.sin((4 * Math.PI) / 180);
      if (lightDirection.y < minY) {
        const horizontal = Math.hypot(lightDirection.x, lightDirection.z) || 1;
        const scale = Math.sqrt(1 - minY * minY) / horizontal;
        lightDirection.set(
          lightDirection.x * scale,
          minY,
          lightDirection.z * scale,
        );
      }
      sun.color.setHex(preset.sun.color).lerp(LOW_SUN_COLOR, 1 - warm);
      sun.intensity = preset.sun.intensity * dayVisibility * (0.4 + 0.6 * warm);
    } else {
      lightDirection.copy(MOON_DIRECTION);
      sun.color.copy(MOON_COLOR);
      sun.intensity = preset.sun.intensity * 0.14 * moonVisibility;
    }
    sun.position.copy(lightDirection).multiplyScalar(SUN_DISTANCE);

    // 轮廓光始终站在主光的另一侧补背光面，方位跟着主光转
    rimDirection
      .set(
        -lightDirection.x,
        Math.max(lightDirection.y * 0.55, 0.28),
        -lightDirection.z,
      )
      .normalize();
    rim.position.copy(rimDirection).multiplyScalar(600);
  }

  function applyNightOverlay(): void {
    const f = nightFactor;
    const preset = activePreset;

    ambient.intensity = preset.ambient.intensity * (1 - 0.75 * f);
    nightAmbient.setHex(preset.ambient.color).lerp(NIGHT_AMBIENT, f);
    ambient.color.copy(nightAmbient);

    hemisphere.intensity = preset.hemisphere.intensity * (1 - 0.6 * f);
    nightSky.setHex(preset.hemisphere.sky).lerp(NIGHT_HEMIS_SKY, f);
    nightGround.setHex(preset.hemisphere.ground).lerp(NIGHT_HEMIS_GROUND, f);
    hemisphere.color.copy(nightSky);
    hemisphere.groundColor.copy(nightGround);

    rim.intensity = preset.rim.intensity * (1 - 0.5 * f);

    renderer.toneMappingExposure = preset.exposure * (1 - 0.16 * f);
    scene.environmentIntensity = preset.environment * (1 - 0.55 * f);

    if (preset.fog) {
      nightFog.setHex(preset.fog.color).lerp(NIGHT_FOG, f);
      fog.color.copy(nightFog);
    }
  }

  function applyMood(mood: SceneMood): void {
    const preset = MOODS[mood];
    activePreset = preset;

    renderer.toneMappingExposure = preset.exposure;

    ambient.color.setHex(preset.ambient.color);
    ambient.intensity = preset.ambient.intensity;

    hemisphere.color.setHex(preset.hemisphere.sky);
    hemisphere.groundColor.setHex(preset.hemisphere.ground);
    hemisphere.intensity = preset.hemisphere.intensity;

    rim.color.setHex(preset.rim.color);
    rim.intensity = preset.rim.intensity;

    if (preset.fog) {
      fog.color.setHex(preset.fog.color);
      fog.near = preset.fog.near;
      fog.far = preset.fog.far;
      scene.fog = fog;
    } else {
      scene.fog = null;
    }

    scene.environmentIntensity = preset.environment;
    applyNightOverlay();
    applySun();
  }

  applyMood('sunset');

  return {
    renderer,
    scene,
    camera,
    applyMood,
    setSun(direction: { x: number; y: number; z: number }, elevationDeg: number) {
      sunDirection.set(direction.x, direction.y, direction.z).normalize();
      sunElevationDeg = elevationDeg;
      applySun();
    },
    setNightFactor(factor: number) {
      nightFactor = Math.min(1, Math.max(0, factor));
      applyNightOverlay();
    },
    getNightFactor: () => nightFactor,
    setShadowExtent,
    render() {
      /**
       * Cesium 每帧都会把 GL 状态改一遍，而 three 的状态缓存对此一无所知。
       * 缓存和真实状态一旦对不上，three 就会跳过本该下发的状态设置——
       * 最典型的是阴影 pass 的深度写入被跳过，阴影贴图全是无效值，
       * 于是整座模型都判定成"被遮挡"：墙面发冷灰、屋顶发黑。
       * 渲染前把缓存清成"未知"，让 three 重新下发一遍状态；代价只是一次状态重设。
       */
      renderer.state.reset();
      // 深度由 autoClearDepth 负责清（Cesium 留下的深度不能留，否则模型会被球体挡掉）
      renderer.render(scene, camera);
    },
    setSize(width: number, height: number, updateStyle = false) {
      this.renderer.setSize(width, height, updateStyle);
    },
    dispose() {
      environment?.dispose();
      renderer.dispose();
    },
  };
}
