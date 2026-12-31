import type { LonLat } from '../shared/types/coords';

/** 场景级配置：初始中心、相机与融合开关 */
export interface SceneConfig {
  /** 场景原点（ENU 切平面原点，通常为建筑/城堡中心） */
  origin: LonLat;
  /** 相机注视点的高度（米） */
  targetHeight: number;
  /** 相机到注视点的距离（米） */
  viewRange: number;
  /** 初始朝向角（绕天轴，度） */
  heading: number;
  /** 初始俯仰角（度，负值俯视） */
  pitch: number;
}

export const sceneConfig: SceneConfig = {
  // 德国巴伐利亚阿尔卑斯山区，新天鹅堡附近。
  // 场景没有加载地形数据（地面恒为 0 m），高度必须写 0，否则整座山悬在空中；
  // 山体的实际海拔（约 965 m）由模型自身的山体厚度体现（山脚在 0，平台在 ~124 m）。
  origin: { longitude: 10.7498, latitude: 47.5576, height: 0 },
  // 相机注视点抬高到城堡平台上方约 25 m
  targetHeight: 149,
  viewRange: 290,
  heading: -8,
  pitch: -25,
};
