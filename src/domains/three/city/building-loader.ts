import { Box3, FrontSide, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

/** 城市塔楼 GLB 是 Draco 压缩：解码器从 public/draco 加载，全站共享一个实例 */
const dracoLoader = new DRACOLoader().setDecoderPath(`${import.meta.env.BASE_URL}draco/`);

export interface CityBuildingOptions {
  /** GLB 地址 */
  url: string;
  /** 缩放后的建筑高度（米） */
  targetHeight: number;
  /** 绕 Y 轴旋转（度），用于和街区/影像对齐 */
  rotationDeg?: number;
  /** 节点名，方便在控制台排查 */
  name?: string;
  /**
   * 写实模型：保留 Blender 导出的 PBR 材质（玻璃反射、金属高光、灯带自发光），
   * 不再按低模资产的方式把粗糙度和金属度压平。
   */
  realistic?: boolean;
}

/**
 * 加载城市地标模型，做两件归一化处理：
 * 1. 按包围盒等比缩放，让建筑高度等于 `targetHeight`；
 * 2. 把底面中心对齐到父节点原点，这样 `SitePlacement` 只需要管位置。
 *
 * `realistic: true` 用于本项目程序化生成的写实地标：
 * 保留玻璃/金属/自发光灯带等 PBR 材质；未开启时按 CC0 低模资产处理。
 */
export async function loadCityBuilding(options: CityBuildingOptions): Promise<Group> {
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
      if (material instanceof MeshStandardMaterial) {
        if (options.realistic) {
          // 写实地标：材质本身就是 Blender 里调好的 PBR 参数，保持原样
          material.envMapIntensity = 1.15;
          // 保留外立面灯带 / 窗户的自发光，并兜底亮度，避免白昼环境下被压成一片平色
          if (material.emissive.getHex() !== 0) {
            material.emissiveIntensity = Math.max(material.emissiveIntensity, 1.0);
          }
          if (!material.transparent) material.side = FrontSide;
        } else {
          // 低模贴图很平，压一点高光避免像塑料
          material.roughness = Math.max(material.roughness, 0.72);
          material.metalness = Math.min(material.metalness, 0.12);
          material.envMapIntensity = 0.6;
          // 低模建筑都是封闭壳体：双面渲染会把背面的内壁也画出来，
          // 贴得近的地方（楼层线、檐口、退台）就会出现"后面的面盖住前面的面"。
          if (!material.transparent) material.side = FrontSide;
        }
      }
    }
  });

  const box = new Box3().setFromObject(model);
  const size = new Vector3();
  const center = new Vector3();
  box.getSize(size);
  box.getCenter(center);

  const scale = options.targetHeight / Math.max(size.y, 0.001);
  model.scale.setScalar(scale);
  model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);

  // 旋转放在中间层：先平移归位，再绕底面中心转，最后交给 placement 定位
  const pivot = new Group();
  pivot.rotation.y = ((options.rotationDeg ?? 0) * Math.PI) / 180;
  pivot.add(model);

  const root = new Group();
  root.name = options.name ?? 'CityBuilding';
  root.add(pivot);
  return root;
}
