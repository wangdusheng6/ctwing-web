import {
  Box3,
  FrontSide,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Vector3,
  type BufferGeometry,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export interface CastleAsset {
  /** 立即加入场景；GLB 就绪后自动填入内容 */
  root: Group;
  /** GLB 加载 + 落地 + 削平台全部完成后 resolve；失败则 reject（由 bootstrap 显示错误） */
  ready: Promise<Group>;
}

/**
 * Blender 导出的顶点色有坑：19 个子网格里 18 个的 COLOR_0 全是 [0,0,0,0]。
 * three 会把它乘进 baseColor，于是整座山和城堡变成纯黑剪影（只剩自发光窗户）。
 * 这里采样判断顶点色是否可用，不可用就丢掉这一层，回退到材质的 baseColor。
 */
function dropUnusableVertexColors(geometry: BufferGeometry): void {
  const color = geometry.getAttribute('color');
  if (!color) return;

  const step = Math.max(1, Math.floor(color.count / 2048));
  for (let i = 0; i < color.count; i += step) {
    if (color.getX(i) > 0.02 || color.getY(i) > 0.02 || color.getZ(i) > 0.02) return;
  }
  geometry.deleteAttribute('color');
}

/**
 * 地形分类只能看**材质名**：GLB 是「1 个 mesh + 19 个 primitive」的 Blender 导出，
 * GLTFLoader 拆出来的 19 个 Mesh 全部继承同一个 node 名
 * （`Mountain | continuous sculpted terrain`），按 mesh 名分类会把城堡本体也当成山体。
 * 真正可区分的标签在材质上：`Mountain | ...` / `Forest | ...` / `Road | ...` 是地形，
 * `Retaining walls` / `Terraces` / `Walls` / `Roofs` 等是建筑本体。
 */
const TERRAIN_MATERIAL = /^(Mountain|Forest|Road)/;

/** 平台外围的渐变裙坡宽度（footprint 的倍数），用来把断崖削成自然坡。 */
const SKIRT_REACH = 1.35;

function terrainTag(mesh: Mesh): string {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return materials.map((material) => material?.name ?? '').join(' ');
}

/**
 * 让城堡真正坐在山顶上。
 *
 * Blender 里城堡平台与山体是分开摆的两块：平台是 ±33 m 的矩形平板，
 * 而山体在平台边缘处已经往下掉十几米，于是整座城堡"悬在山脊上方、底下露着柱子"。
 * 只垂直平移救不了这个问题——山峰中间凸起，往上顶会把城堡埋掉，往下沉边缘又悬空。
 *
 * 做法：把城堡 footprint 范围内的山体顶点削平到平台底面高度，
 * 削出一块真正的山顶平台，城堡就落在自己脚下这块地上了。
 */
function seatCastle(root: Object3D): void {
  const terrain: Mesh[] = [];
  const castle: Mesh[] = [];
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    (TERRAIN_MATERIAL.test(terrainTag(object)) ? terrain : castle).push(object);
  });
  if (terrain.length === 0 || castle.length === 0) return;

  root.updateMatrixWorld(true);
  // 一律在 **root 局部坐标系** 里算：root 可能已经被摆到 ECEF 位置（切站点重建场景时），
  // 直接用 matrixWorld 会把山体算成 -5e6 量级的坐标。
  const rootInverse = new Matrix4().copy(root.matrixWorld).invert();

  const castleBox = new Box3();
  for (const mesh of castle) castleBox.expandByObject(mesh);
  if (castleBox.isEmpty()) return;
  castleBox.applyMatrix4(rootInverse);

  const centerX = (castleBox.min.x + castleBox.max.x) / 2;
  const centerZ = (castleBox.min.z + castleBox.max.z) / 2;
  const halfX = (castleBox.max.x - castleBox.min.x) / 2;
  const halfZ = (castleBox.max.z - castleBox.min.z) / 2;
  // 平台面比台地底面高 0.3 m：山体微微咬进台地，从任何角度看都不会透光。
  // （实测 footprint 6×6 网格逐格检查，低 0.6 m 时仍能从侧下方看到缝）
  const plateau = castleBox.min.y + 0.3;
  console.info(
    `[castle] seatCastle terrain=${terrain.length} castle=${castle.length}`,
    `box=(${castleBox.min.x.toFixed(1)},${castleBox.min.y.toFixed(1)},${castleBox.min.z.toFixed(1)})`,
    `↔(${castleBox.max.x.toFixed(1)},${castleBox.max.y.toFixed(1)},${castleBox.max.z.toFixed(1)})`,
    `plateau=${plateau.toFixed(1)}`,
  );

  const world = new Vector3();
  const local = new Vector3();
  const toRoot = new Matrix4();
  const inverse = new Matrix4();

  for (const mesh of terrain) {
    const position = mesh.geometry.getAttribute('position');
    if (!position) continue;
    toRoot.copy(rootInverse).multiply(mesh.matrixWorld);
    inverse.copy(toRoot).invert();

    let changed = false;
    for (let index = 0; index < position.count; index += 1) {
      world.fromBufferAttribute(position, index).applyMatrix4(toRoot);
      // footprint 归一化：矩形半径 1 = 台地边缘，1.35 之外的山体不动
      const reach = Math.max(Math.abs(world.x - centerX) / halfX, Math.abs(world.z - centerZ) / halfZ);
      if (reach > SKIRT_REACH) continue;

      // 抬升必须避免：`Road` 的顶点一直伸到山脚（y≈7），把它填到平台高度会拉出一根竖柱。
      // 所以只削不填——高过平台面的削到平台面，内圈削平、外圈按半径渐变出一圈碎石裙坡，
      // 否则平台边缘是一刀垂直断崖，从侧面看仍像一块浮板。
      const falloff = reach <= 1 ? 0 : (reach - 1) / (SKIRT_REACH - 1);
      const excess = Math.max(0, world.y - plateau);
      if (excess <= 0.05) continue;

      world.y = plateau + excess * falloff;
      local.copy(world).applyMatrix4(inverse);
      position.setXYZ(index, local.x, local.y, local.z);
      changed = true;
    }

    if (changed) {
      position.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingSphere();
    }
  }
}

/** 加载 Blender 城堡。GLB 缺失或损坏时直接 reject——不再有程序化后备模型掩盖问题。 */
export function loadCastleModel(): CastleAsset {
  const root = new Group();
  root.name = 'WanlonCastleAsset';

  const url = `${import.meta.env.BASE_URL}models/wanlon-castle.glb`;
  const ready = new GLTFLoader()
    .loadAsync(url)
    .then((gltf) => {
      gltf.scene.name = 'WanlonCastleBlender';
      gltf.scene.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        object.castShadow = true;
        object.receiveShadow = true;
        dropUnusableVertexColors(object.geometry);
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (material instanceof MeshStandardMaterial) {
            material.envMapIntensity = 0.8;
            if (!object.geometry.getAttribute('color')) {
              material.vertexColors = false;
              material.needsUpdate = true;
            }
            // 城堡是**空壳**：墙、屋顶都只有一层朝外的面，没有厚度。
            // 双面渲染时，对面墙的内侧、屋顶的内表面也会被画出来，
            // 这些背面在"后墙 vs 前墙""屋顶 vs 檐口"这种贴得很近的地方会盖到正面上去，
            // 看起来就是"后面的东西挡在前面的东西前面"。GLB 的面朝向是朝外的，剔除背面即可。
            if (!material.transparent) material.side = FrontSide;
            // 削平山体后挡土墙那 13 m 外壁会整圈露出来，原色 0x77776c 在强天光下
            // 像一块发亮的塑料板；压成暗暖灰，从俯视角度看它就是一块岩石基座。
            if (/^Retaining walls/.test(material.name)) {
              material.color.setHex(0x565a4e);
              material.roughness = 1;
              material.metalness = 0;
            }
          }
        }
      });
      root.add(gltf.scene);
      root.updateMatrixWorld(true);
      // 山脚落地：GLB 原点在山顶平台，山体一直伸到 y ≈ -124。
      // 这里的地球没有装地形（地面恒为 0 m），不把底边抬到 0，整座山就悬在空中。
      // 同样要换算到 root 局部：root 若已被摆到 ECEF，直接读世界 bbox 会拿到 -5e6。
      const bounds = new Box3().setFromObject(gltf.scene);
      bounds.applyMatrix4(new Matrix4().copy(root.matrixWorld).invert());
      if (Number.isFinite(bounds.min.y)) gltf.scene.position.y -= bounds.min.y;

      root.updateMatrixWorld(true);
      // 城堡平台还要单独落到山脊上（GLB 里两者原本是悬空的）
      seatCastle(root);
      root.updateMatrixWorld(true);
      return root;
    });

  return { root, ready };
}
