import type { ECEF } from './coords';

/** 运行设备类型 */
export type DeviceKind = 'mobile' | 'desktop' | 'unknown';

/** 全局运行态（供 HUD / 调试面板订阅） */
export interface RuntimeState {
  /** 融合应用是否已启动 */
  ready: boolean;
  /** Cesium 与 Three 是否已共享上下文并完成同步 */
  fusionReady: boolean;
  device: DeviceKind;
  /** 最近一帧的渲染帧率 */
  fps: number;
}

/** 相机姿态（ECEF 位置 + 欧拉角，角度制） */
export interface CameraPose {
  position: ECEF;
  heading: number;
  pitch: number;
  roll: number;
}
