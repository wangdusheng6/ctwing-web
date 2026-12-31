import { BufferGeometry, FrontSide, Group, Mesh, MeshStandardMaterial, type Material } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export interface TfDistrictModel {
  /** 模型根节点（坐标为 ENU 局部坐标：+x 东、+y 上、-z 北） */
  root: Group;
  /** 主楼幕墙：一个 glTF 网格含多个 primitive 时会被拆成多个 Mesh，这里全部收下 */
  facade: Mesh[];
  floor11: Mesh | null;
  upperFloors: Mesh[];
}

/** 片区里的四类表面，材质规则各不相同 */
type Surface = 'glass' | 'ground' | 'road' | 'interior' | 'realistic';

/**
 * 按材质名判定表面。
 *
 * 不能按网格名判定：GLB 里带的是 mesh 名（`网格.2084` / `网格.001` / `Mesh`），
 * 节点名（`buildings.620` / `paths` / `TFbuilding`）只出现在节点上，网格本身拿不到。
 * 三个材质名是 Blender 导出时留下的，改动模型时要同步这里。
 */
const SURFACE_BY_MATERIAL: Record<string, Surface> = {
  'Grid Wireframe': 'glass',
  '材质.001': 'ground',
  材质: 'road',
};

/** 兜底：材质名对不上时再看节点 / 网格名 */
const SURFACE_BY_MESH: Record<string, Surface> = {
  TFbuilding: 'glass',
  'buildings.620': 'ground',
  paths: 'road',
};

/**
 * 通服大厦写实塔楼的材质名前缀。
 * 这些材质的金属度 / 粗糙度 / 自发光都是 Blender 里调好的，
 * 片区加载不能再按"示意模型"那套规则压暗压平。
 */
const REALISTIC_PREFIXES = [
  'Curtain wall',
  'Facade',
  'Podium',
  'Lobby',
  'Entrance',
  'Side wing',
  'Roof',
  'Tower',
  'Windows',
  'Sign',
];

function surfaceOf(materialName: string, meshName: string): Surface {
  if (REALISTIC_PREFIXES.some((prefix) => materialName.startsWith(prefix))) {
    return 'realistic';
  }
  return SURFACE_BY_MATERIAL[materialName] ?? SURFACE_BY_MESH[meshName] ?? 'interior';
}

/**
 * 片区材质修正。
 *
 * GLB 里主楼是「Grid Wireframe」半透明网格 + 近满值的泛光蓝，原样渲染会互相遮挡出条纹、
 * 糊成一块霓虹板；周边体块和地面共用一个近白的蓝色材质，不压暗就整片过曝成白纸。
 */
function polishMaterial(material: MeshStandardMaterial, surface: Surface): void {
  if (surface === 'realistic') {
    // 写实塔楼：金属度、粗糙度、自发光都保持 Blender 里的设定
    material.envMapIntensity = 1.1;
    if (!material.transparent) material.side = FrontSide;
    material.needsUpdate = true;
    return;
  }
  material.envMapIntensity = 0.9;
  material.metalness = Math.min(material.metalness, 0.15);

  switch (surface) {
    case 'glass':
      material.transparent = true;
      // 半透明网格面片互相遮挡会闪，交给排序就够了
      material.depthWrite = false;
      material.roughness = Math.min(material.roughness, 0.45);
      // 幕墙压成冷青玻璃色：原材质是纯白，强天光下会整块洗成白板
      material.color.setHex(0x9ec8dd);
      material.emissiveIntensity = 0.35;
      break;
    case 'ground':
      // 地面板：压到近黑，发光路网和浅灰体块才立得住（体块加载后会被拆出去单独上色）
      material.color.setHex(0x272c33);
      material.roughness = 0.88;
      material.emissiveIntensity = 0;
      break;
    case 'road':
      material.roughness = 0.62;
      material.emissiveIntensity = 0.9;
      break;
    default:
      material.roughness = Math.max(material.roughness, 0.62);
      material.emissiveIntensity = material.emissive.getHex() === 0 ? 0 : 0.75;
  }

  // 体块、地面、楼层内部都是封闭壳体：留着双面渲染会把背面内壁也画出来，
  // 楼层线、退台这些贴得很近的地方就会"后面的面盖住前面的面"。
  // 幕墙现在是实体灰，同样只画正面。
  if (!material.transparent) material.side = FrontSide;

  material.needsUpdate = true;
}

/** 地址板块的地面与体块共用材质名的那个名字（Blender 导出留下的） */
const GROUND_MATERIAL = '材质.001';
/** 周边体块的颜色：近白的中性灰，和压暗的地面拉开层次 */
const BLOCK_COLOR = 0xbcc2ca;
/** 判定「地面板」的高度上限（ENU 局部坐标）：主平台在 -0.5 / -2.1，抬高的人行平台在 1.6 左右 */
const GROUND_TOP_Y = 2.2;

function cloneMaterial(material: Material, meshName: string): Material {
  const cloned = material.clone();
  if (cloned instanceof MeshStandardMaterial) {
    polishMaterial(cloned, surfaceOf(cloned.name, meshName));
  }
  return cloned;
}

/**
 * 把「地面板 + 周边体块」这一个网格按三角形拆成两块，好让地面继续保持深色、体块单独上灰。
 *
 * GLB 里这两者共用一个网格一个材质，也不连通（1262 个岛屿，其中最大那块地面板和它的
 * 楼是接在一起的），所以不能按节点或材质拆。这里只按三角形的朝向和高度判：
 * 朝上、且落在街道标高附近的算地面，其余（楼体墙面、楼顶）算体块。
 */
function splitGroundAndBlocks(mesh: Mesh): void {
  const geometry = mesh.geometry;
  const index = geometry.getIndex();
  const position = geometry.getAttribute('position');
  if (!index || !position) return;

  mesh.updateWorldMatrix(true, false);
  const m = mesh.matrixWorld.elements;
  const toWorld = (v: number): [number, number, number] => {
    const x = position.getX(v);
    const y = position.getY(v);
    const z = position.getZ(v);
    return [
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14],
    ];
  };

  const triangleCount = index.count / 3;
  const groundIndex: number[] = [];
  const blockIndex: number[] = [];

  for (let t = 0; t < triangleCount; t += 1) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    const pa = toWorld(a);
    const pb = toWorld(b);
    const pc = toWorld(c);

    const ux = pb[0] - pa[0];
    const uy = pb[1] - pa[1];
    const uz = pb[2] - pa[2];
    const vx = pc[0] - pa[0];
    const vy = pc[1] - pa[1];
    const vz = pc[2] - pa[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    const facingUp = length > 0 && Math.abs(ny / length) > 0.7;
    const centerY = (pa[1] + pb[1] + pc[1]) / 3;

    (facingUp && centerY <= GROUND_TOP_Y ? groundIndex : blockIndex).push(a, b, c);
  }

  if (blockIndex.length === 0) return;

  const buildGeometry = (triangles: number[]) => {
    const sub = new BufferGeometry();
    // 顶点属性直接复用，只换索引，省一次 6000 顶点的拷贝
    for (const name of Object.keys(geometry.attributes)) {
      sub.setAttribute(name, geometry.getAttribute(name));
    }
    sub.setIndex(triangles);
    return sub;
  };

  const parent = mesh.parent;
  if (!parent) return;

  const blockMaterial = mesh.material instanceof MeshStandardMaterial
    ? mesh.material.clone()
    : null;
  if (!blockMaterial) return;
  blockMaterial.name = `${blockMaterial.name} | blocks`;
  blockMaterial.color.setHex(BLOCK_COLOR);
  blockMaterial.needsUpdate = true;

  const groundMesh = new Mesh(buildGeometry(groundIndex), mesh.material);
  groundMesh.name = mesh.name;
  groundMesh.position.copy(mesh.position);
  groundMesh.quaternion.copy(mesh.quaternion);
  groundMesh.scale.copy(mesh.scale);
  groundMesh.castShadow = mesh.castShadow;
  groundMesh.receiveShadow = mesh.receiveShadow;

  const blockMesh = new Mesh(buildGeometry(blockIndex), blockMaterial);
  blockMesh.name = `${mesh.name} | blocks`;
  blockMesh.position.copy(mesh.position);
  blockMesh.quaternion.copy(mesh.quaternion);
  blockMesh.scale.copy(mesh.scale);
  blockMesh.castShadow = mesh.castShadow;
  blockMesh.receiveShadow = mesh.receiveShadow;

  parent.add(groundMesh, blockMesh);
  parent.remove(mesh);
}

/** 加载通服大厦 GLB；按节点名取出外观与 11 楼体块，便于高亮和半透明处理 */
export async function loadTfDistrictModel(url: string): Promise<TfDistrictModel> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const root = gltf.scene;
  root.name = 'TFDistrict';

  const findMesh = (name: string): Mesh | null => {
    const object = root.getObjectByName(name);
    return object instanceof Mesh ? object : null;
  };

  /**
   * 按名字收集网格。
   *
   * 一个 glTF 网格含多个 primitive（Blender 按材质拆分）时，GLTFLoader 会拆成
   * TFbuilding、TFbuilding_1、TFbuilding_2… 十几个 Mesh。只取第一个会漏掉
   * 大半幕墙，11 楼视角的"幕墙半透明"就等于没生效。
   */
  const findMeshes = (name: string): Mesh[] => {
    const list: Mesh[] = [];
    root.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      if (object.name === name || object.name.startsWith(name + '_')) list.push(object);
    });
    return list;
  };

  const facade = findMeshes('TFbuilding');
  const floor11 = findMesh('11floor');
  const upperFloors = ['12floor', '13floor']
    .map(findMesh)
    .filter((mesh): mesh is Mesh => mesh !== null);

  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.castShadow = true;
    object.receiveShadow = true;
    // 克隆材质，避免高亮 / 半透明修改影响共享材质
    object.material = Array.isArray(object.material)
      ? object.material.map((material) => cloneMaterial(material, object.name))
      : cloneMaterial(object.material, object.name);
  });

  // 地面与周边体块是同一个网格，拆开后地面留深色、体块单独上灰
  const groundMesh = root.getObjectByName('buildings620');
  if (groundMesh instanceof Mesh && (groundMesh.material as Material).name === GROUND_MATERIAL) {
    splitGroundAndBlocks(groundMesh);
  }

  return { root, facade, floor11, upperFloors };
}
