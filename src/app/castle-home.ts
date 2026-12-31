import type { Group } from 'three';
import { loadCityBuilding } from '../domains/three/city/building-loader';

/**
 * 娃娃屋在城堡里的落点（城堡根节点局部坐标）。
 *
 * 局部坐标系：+x 东、+y 上、+z 南（根节点就是站点的 ENU 原点）。
 * 娃娃屋住在城堡主楼（Palas）首层新掏出的那间大厅里——
 * 城堡原来的体块都是实心的，没有内部空间，所以大厅是在模型里凿出来的。
 * 大厅内净空 16 × 17.5 m、净高 5.7 m，地面 y = 128.09 m，
 * 娃娃屋 9.0 × 7.84 m 摆在正中，剖开的南墙与西墙朝大厅开口方向。
 */
export const HOME_STUDIO_SPOT = {
  x: 5.5,
  y: 128.33,
  z: -5.77,
} as const;

/** 娃娃屋节点名：虚化控制器按它排除娃娃屋自己 */
export const HOME_STUDIO_NAME = 'home-studio';

/** 加载娃娃屋并摆到城堡内院的草坪平台上 */
export async function loadHomeStudio(): Promise<Group> {
  const root = await loadCityBuilding({
    url: `${import.meta.env.BASE_URL}models/home-studio.glb`,
    // 模型本身就是 1:1 真实尺寸（包围盒 9.0 × 7.84 × 2.99 m，含阳台与墙顶压边），
    // 把目标高度设成包围盒高度，缩放系数正好是 1.0
    targetHeight: 2.99,
    rotationDeg: 0,
    realistic: true,
    name: HOME_STUDIO_NAME,
  });
  root.position.set(HOME_STUDIO_SPOT.x, HOME_STUDIO_SPOT.y, HOME_STUDIO_SPOT.z);
  return root;
}

