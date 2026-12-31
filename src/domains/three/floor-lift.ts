import { Mesh, MeshStandardMaterial, Plane, Vector3 } from 'three';

/**
 * 「设备层掀盖 / 爆炸视图」的公共实现：通服大厦 11 楼最早做出来的那套动作，
 * 三座城市塔楼（东方明珠 / 广州塔 / 中银大厦）直接复用它，参数一模一样。
 *
 * 做法：在切口高度用两张世界坐标裁剪面把楼体外壳切成两截——
 * - 下截留在原地，原件只渲染切口以下；
 * - 上截是同一份几何体的克隆，只渲染切口以上，进设备层视角时整体上浮；
 * - 抬升与变淡同步推进，上下两截一起压到同一个淡度（不消散、不是实心盖子），
 *   中间的设备层平面因此完整透出来；落回时两截正好拼回一整座楼。
 */
export const FLOOR_LIFT = {
  /** 上半截抬起的距离（米） */
  distance: 24,
  /** 抬到位后上下两截的不透明度（淡影，不是 0） */
  opacity: 0.16,
  /** 抬升 / 落回时长（毫秒） */
  duration: 900,
} as const;

interface LiftedMesh {
  mesh: Mesh;
  /** 克隆件在父节点里的原始 y（落回时回到这个位置） */
  baseY: number;
  materials: Array<{ material: MeshStandardMaterial; opacity: number }>;
}

interface BaseMaterial {
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
}

export interface FloorLiftOptions {
  /** 楼体外壳网格：原件切在切口以下 */
  meshes: Mesh[];
  /**
   * 切口的世界坐标高度。
   * 通服大厦取「12 楼楼板底面」（= 11F 吊顶），塔楼取「设备层板面 + 一层净高」。
   */
  cutY: number;
  /** 打开渲染器的局部裁剪（`renderer.localClippingEnabled = true`） */
  enableClipping?: () => void;
  distance?: number;
  opacity?: number;
  duration?: number;
}

export class FloorLift {
  private readonly meshes: Mesh[];
  private readonly cutY: number;
  private readonly enableClipping?: () => void;
  private readonly distance: number;
  private readonly opacity: number;
  private readonly duration: number;

  private lifted: LiftedMesh[] = [];
  private originals: Array<{ material: MeshStandardMaterial; base: BaseMaterial }> = [];
  private planes: { above: Plane; below: Plane } | null = null;
  private built = false;
  /** 0 = 楼体合拢（实心），1 = 上半截抬起并淡到 opacity */
  private value = 0;
  private anim: { fromValue: number; toValue: number; fromFade: number; toFade: number; start: number } | null =
    null;

  constructor(options: FloorLiftOptions) {
    this.meshes = options.meshes;
    this.cutY = options.cutY;
    this.enableClipping = options.enableClipping;
    this.distance = options.distance ?? FLOOR_LIFT.distance;
    this.opacity = options.opacity ?? FLOOR_LIFT.opacity;
    this.duration = options.duration ?? FLOOR_LIFT.duration;
  }

  /** 当前抬升进度（0~1），调用方可据此判断是否处于掀盖状态 */
  get progress(): number {
    return this.value;
  }

  /** 目标 1 = 抬起并变淡，0 = 落回原位、恢复实心 */
  set(target: 0 | 1): void {
    this.build();
    if (!this.built) return;
    const now = typeof performance === 'undefined' ? Date.now() : performance.now();
    this.anim = {
      fromValue: this.value,
      toValue: target,
      fromFade: this.currentFade(),
      toFade: target === 1 ? this.opacity : 1,
      start: now,
    };
  }

  /** 每帧推进；time 为毫秒（与 markers 同一个时钟） */
  update(time: number): void {
    const anim = this.anim;
    if (!anim) return;
    const span = Math.max(1, this.duration);
    const raw = Math.min(1, Math.max(0, (time - anim.start) / span));
    const eased = 1 - (1 - raw) ** 3;
    this.value = anim.fromValue + (anim.toValue - anim.fromValue) * eased;
    const fade = anim.fromFade + (anim.toFade - anim.fromFade) * eased;
    if (raw >= 1) {
      this.anim = null;
      this.value = anim.toValue;
    }
    this.apply(this.value, fade);
  }

  private currentFade(): number {
    // 动画中途被反向时，从当前实际淡度接着走
    const first = this.originals[0];
    if (!first || first.base.opacity <= 0) return 1;
    return Math.min(1, Math.max(0, first.material.opacity / first.base.opacity));
  }

  private build(): void {
    if (this.built || this.meshes.length === 0) return;
    this.built = true;
    this.enableClipping?.();
    this.planes = {
      above: new Plane(new Vector3(0, 1, 0), -this.cutY),
      below: new Plane(new Vector3(0, -1, 0), this.cutY),
    };

    for (const mesh of this.meshes) {
      const parent = mesh.parent;
      if (!parent) continue;
      // clone(false)：几何体共用，只多一份材质和一层节点
      const copy = mesh.clone(false);
      copy.name = `${mesh.name} | lifted`;
      const source = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const entries = source.map((material) => {
        const cloned = material.clone() as MeshStandardMaterial;
        cloned.clippingPlanes = [this.planes!.above];
        cloned.clipShadows = true;
        // 透明通道提前打开，避免动画中途重编译着色器
        cloned.transparent = true;
        cloned.depthWrite = false;
        cloned.needsUpdate = true;
        return { material: cloned, opacity: material.opacity };
      });
      const materials = entries.map((entry) => entry.material);
      copy.material = materials.length === 1 ? materials[0] : materials;
      copy.visible = true;
      parent.add(copy);
      this.lifted.push({ mesh: copy, baseY: copy.position.y, materials: entries });
    }

    // 原件从此只在切口以下渲染；上截由克隆件负责
    for (const mesh of this.meshes) {
      const source = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of source) {
        if (!material) continue;
        material.clippingPlanes = [this.planes.below];
        material.clipShadows = true;
        material.needsUpdate = true;
        this.originals.push({
          material: material as MeshStandardMaterial,
          base: {
            opacity: material.opacity,
            transparent: material.transparent,
            depthWrite: material.depthWrite,
          },
        });
      }
    }
  }

  private apply(value: number, fade: number): void {
    const offset = value * this.distance;
    for (const item of this.lifted) {
      // 归零时两截正好拼回一整座楼（切口互补、不重叠），所以一直保持着，不做显隐切换
      item.mesh.position.y = item.baseY + offset;
      item.mesh.castShadow = value < 0.02;
      for (const entry of item.materials) entry.material.opacity = entry.opacity * fade;
    }

    // 切口以下那一截跟着一起变淡：上下统一成同一层淡影，设备层不会夹在实心楼体里
    const dimmed = fade < 0.999;
    for (const item of this.originals) {
      const material = item.material;
      const base = item.base;
      const wantsTransparent = dimmed ? true : base.transparent;
      if (material.transparent !== wantsTransparent) {
        // 透明通道开关会让着色器变一次，只在切换时重编译，别逐帧刷
        material.transparent = wantsTransparent;
        material.needsUpdate = true;
      }
      material.depthWrite = dimmed ? false : base.depthWrite;
      material.opacity = base.opacity * fade;
    }
  }
}
