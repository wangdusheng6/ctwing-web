import { Box3, FrontSide, Group, Matrix4, Mesh, MeshStandardMaterial, Object3D, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

/** 内景 GLB 是 Draco 压缩：解码器从 public/draco 加载，与城市地标共用同一份 */
const dracoLoader = new DRACOLoader().setDecoderPath(`${import.meta.env.BASE_URL}draco/`);

export interface OfficeFloorAsset {
  /** 内景根节点：已按 11F 参考楼板缩放摆好，直接挂到片区根节点下 */
  root: Group;
  /** 顶棚：俯视取景时藏起来，露出整层平面 */
  ceiling: Mesh | null;
  /** 整层外墙：镜头在楼外时藏起来，否则一圈白墙把内景全挡住 */
  perimeterWall: Object3D | null;
  /** 内景地板标高（片区局部坐标，Three ENU：+x 东、+y 上、-z 北） */
  floorHeight: number;
  /** 内景在片区局部坐标里的中心 */
  center: Vector3;
}

/**
 * GLTFLoader 会把节点名里的空格换成下划线（`Office · ceiling` → `Office_·_ceiling`），
 * 直接按原名 getObjectByName 拿不到，这里按归一化后的名字找。
 */
function findByName(root: Object3D, name: string): Object3D | null {
  const target = name.replace(/[_\s]+/g, ' ').trim().toLowerCase();
  let hit: Object3D | null = null;
  root.traverse((object) => {
    if (hit) return;
    if (object.name.replace(/[_\s]+/g, ' ').trim().toLowerCase() === target) hit = object;
  });
  return hit;
}

/**
 * 加载通服大厦标准层内景，并摆到 11F 参考楼板上。
 *
 * 内景按 1:1 真实尺度建（整层约 70 × 35 m），这里等比缩放到参考楼板的尺寸，
 * 地板落在楼板顶面、平面居中——网页端看到的就是一层带家具的办公室。
 */
export async function loadOfficeFloor(options: {
  url: string;
  /** 片区根节点：内景作为它的子节点，跟着站点一起被摆放 */
  districtRoot: Group;
  /** 11F 参考楼板（片区根节点下的网格） */
  slab: Mesh;
}): Promise<OfficeFloorAsset> {
  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);
  const gltf = await loader.loadAsync(options.url);
  const model = gltf.scene;

  model.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.castShadow = true;
    object.receiveShadow = true;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!(material instanceof MeshStandardMaterial)) continue;
      // 内景是室内 PBR：保留 Blender 调好的质感，只压一点金属度免得整片发亮
      material.envMapIntensity = 1.0;
      material.metalness = Math.min(material.metalness, 0.25);
      material.roughness = Math.max(material.roughness, 0.5);
      if (!material.transparent) material.side = FrontSide;
    }
  });

  const box = new Box3().setFromObject(model);
  const size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());

  // 参考楼板：换算到片区根节点的局部坐标（根节点自身带摆放偏移，只做平移）
  options.districtRoot.updateWorldMatrix(true, false);
  options.slab.updateWorldMatrix(true, false);
  const rootPos = options.districtRoot.getWorldPosition(new Vector3());
  const slabBox = new Box3()
    .setFromObject(options.slab)
    .translate(rootPos.clone().negate());
  const slabSize = slabBox.getSize(new Vector3());

  // 楼板在片区里被旋转过（合并塔楼时按包络主轴对齐），内景要跟着转，
  // 否则长边会横着塞不进楼板。楼板与塔楼都是正交的，矩阵算出来的角度常带两三度零头，
  // 直接用它会让内景和楼板「歪着叠」——吸附到最近的 90° 倍数才对得上。
  const relative = new Matrix4()
    .copy(options.districtRoot.matrixWorld)
    .invert()
    .multiply(options.slab.matrixWorld);
  const axis = new Vector3().setFromMatrixColumn(relative, 0);
  const rawAngle = Math.atan2(-axis.z, axis.x);
  const quarter = Math.PI / 2;
  const angle = Math.round(rawAngle / quarter) * quarter;

  // 旋转后内景平面在片区坐标系里的外接尺寸
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const spanX = size.x * cos + size.z * sin;
  const spanZ = size.x * sin + size.z * cos;

  // 等比缩放并留一点边：内景平面比楼板小一圈，看起来像楼板上的楼层模型
  const scale = Math.min(slabSize.x / Math.max(spanX, 0.001), slabSize.z / Math.max(spanZ, 0.001)) * 0.97;

  model.position.set(-center.x, -box.min.y, -center.z);
  model.scale.setScalar(scale);

  const root = new Group();
  root.name = 'OfficeFloor11F';
  root.add(model);
  root.rotation.y = angle;
  root.position.set(slabBox.min.x + slabSize.x * 0.5, slabBox.max.y, slabBox.min.z + slabSize.z * 0.5);

  const ceiling = (findByName(model, 'Office · ceiling') as Mesh | undefined) ?? null;
  // 整层外墙照留（娃娃屋式、墙不高，俯看能看进平面）；顶棚必须藏掉，
  // 否则它是一整块白色吊顶板，从上面看只看到一片白
  const perimeterWall = findByName(model, 'Office · perimeter wall');
  // 默认不显示：只有切到 11 楼（内景）视角才亮出来
  root.visible = false;
  if (ceiling) ceiling.visible = false;

  return {
    root,
    ceiling,
    perimeterWall,
    floorHeight: slabBox.max.y,
    center: new Vector3(
      slabBox.min.x + slabSize.x * 0.5,
      slabBox.max.y,
      slabBox.min.z + slabSize.z * 0.5,
    ),
  };
}
