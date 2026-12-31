import { Mesh, MeshStandardMaterial, type Object3D } from 'three';

/** 与城堡加载器一致：材质名以 Mountain / Forest / Road 开头的是地形，不参与虚化 */
const TERRAIN_MATERIAL = /^(Mountain|Forest|Road)/;

/**
 * 大厅内衬与顶棚不参与虚化：它们是"房间"本身，
 * 跟着城堡一起淡掉的话，就看不出娃娃屋是住在屋里。
 */
const HALL_LINING = /^Hall · /;

/** 虚化参数：与通服大厦 11 楼幕墙保持一致 */
const GHOST_OPACITY = 0.06;
const GHOST_EMISSIVE = 0.12;

interface MaterialSnapshot {
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  emissiveIntensity: number;
}

/** 判断某个节点是否挂在指定子树下面（用来排除娃娃屋） */
function isUnder(object: Object3D, ancestor: Object3D): boolean {
  let current: Object3D | null = object;
  while (current) {
    if (current === ancestor) return true;
    current = current.parent;
  }
  return false;
}

/**
 * 城堡虚化控制器。
 *
 * 娃娃屋摆进城堡内院之后，取景时要让整座城堡"退场"——
 * 做法和通服大厦 11 楼一样：材质降到 6% 不透明、关闭深度写入、自发光压暗，
 * 同时关掉投影（否则半透明的墙照样会在地面上留下一大块纯黑影）。
 *
 * 山体与树林不参与虚化：平台面要留住，否则娃娃屋会悬在半空、脚下是天空。
 */
export class CastleGhostController {
  private readonly meshes: Mesh[] = [];
  private readonly meshShadows: boolean[] = [];
  private readonly materials: MeshStandardMaterial[] = [];
  private readonly snapshots: MaterialSnapshot[] = [];
  private ghosted = false;

  constructor(root: Object3D, exclude?: Object3D) {
    root.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      if (exclude && isUnder(object, exclude)) return;
      const list = Array.isArray(object.material) ? object.material : [object.material];
      const tag = list.map((material) => material?.name ?? '').join(' ');
      if (TERRAIN_MATERIAL.test(tag)) return;

      this.meshes.push(object);
      this.meshShadows.push(object.castShadow);
      if (HALL_LINING.test(tag)) return;
      for (const material of list) {
        if (!(material instanceof MeshStandardMaterial)) continue;
        this.materials.push(material);
        this.snapshots.push({
          opacity: material.opacity,
          transparent: material.transparent,
          depthWrite: material.depthWrite,
          emissiveIntensity: material.emissiveIntensity,
        });
      }
    });
  }

  get isGhosted(): boolean {
    return this.ghosted;
  }

  /** 打开 / 关闭虚化；重复调用同一状态不会重复改材质 */
  setGhost(on: boolean): void {
    if (on === this.ghosted) return;
    this.ghosted = on;

    for (let index = 0; index < this.meshes.length; index += 1) {
      this.meshes[index].castShadow = on ? false : this.meshShadows[index];
    }

    for (let index = 0; index < this.materials.length; index += 1) {
      const material = this.materials[index];
      const snapshot = this.snapshots[index];
      if (on) {
        material.transparent = true;
        material.opacity = GHOST_OPACITY;
        material.depthWrite = false;
        material.emissiveIntensity = GHOST_EMISSIVE;
      } else {
        material.transparent = snapshot.transparent;
        material.opacity = snapshot.opacity;
        material.depthWrite = snapshot.depthWrite;
        material.emissiveIntensity = snapshot.emissiveIntensity;
      }
      material.needsUpdate = true;
    }
  }

  dispose(): void {
    this.setGhost(false);
  }
}
