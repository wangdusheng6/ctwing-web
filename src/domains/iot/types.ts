/** 设备在模型局部坐标系中的位置（米） */
export interface DevicePoint {
  x: number;
  y: number;
  z: number;
}

/** 设备在天翼物联网平台（CTWing / AEP）上的登记状态 */
export interface DevicePlatformInfo {
  provider: 'ctwing';
  productId?: string;
  /** 平台侧设备名（产品内唯一） */
  deviceName?: string;
  /** 设备编号 / deviceSn */
  deviceSn?: string;
  /** 平台返回的 deviceId，删除时用它 */
  deviceId?: string;
  /** synced=已在平台；failed=调用失败；skipped=未配置或无权限，仅本地 */
  state: 'synced' | 'failed' | 'skipped';
  message?: string;
  syncedAt?: number;
  /** 平台侧自动建的规则（温度/湿度告警），新增设备时一起建好 */
  rules?: Array<{
    state: 'synced' | 'failed' | 'skipped';
    ruleId?: string;
    description?: string;
    message?: string;
  }>;
}

/** 由 Blender DEV_* 空物体生成的设备锚点，或页面里手动新增的设备 */
export interface TfDevice {
  id: string;
  name: string;
  type: string;
  floor: string;
  productKey: string;
  deviceName: string;
  /** Blender 坐标：x / y / z */
  blender: DevicePoint;
  /** Three 坐标：+x 东、+y 上、-z 北 */
  three: DevicePoint;
  /** blender=模型里带的锚点；manual=页面新增 */
  source?: 'blender' | 'manual';
  /** 所属站点：castle / tf / shanghai / guangzhou / hongkong；老数据没有该字段时按 tf 处理 */
  site?: string;
  createdAt?: number;
  platform?: DevicePlatformInfo;
}

export interface DeviceConfigFile {
  source?: string;
  coordinateSystem?: string;
  devices: TfDevice[];
}

export type MetricValue = number | string | boolean;

/** 统一后的设备遥测事件（Mock 与 AEP 后端适配器都输出这个结构） */
export interface TelemetryEvent {
  deviceId: string;
  ts: number;
  online: boolean;
  metrics: Record<string, MetricValue>;
  simulated?: boolean;
}

export type TelemetryListener = (event: TelemetryEvent) => void;

/** 遥测数据源接口：页面只依赖这个接口，方便从 Mock 切换到 AEP 后端 */
export interface TelemetrySource {
  start(listener: TelemetryListener): void;
  stop(): void;
}
