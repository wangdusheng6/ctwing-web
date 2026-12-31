import type { MetricValue, TelemetryEvent, TfDevice } from './types';

export interface DeviceTypeInfo {
  label: string;
  color: string;
}

const DEVICE_TYPES: Record<string, DeviceTypeInfo> = {
  temperature_humidity: { label: '温湿度传感器', color: '#22d3ee' },
  hvac: { label: '空调', color: '#f59e0b' },
  light: { label: '照明', color: '#facc15' },
  meter: { label: '电表', color: '#34d399' },
  gateway: { label: '网关', color: '#a78bfa' },
  // 食品饮料产线 / 公用工程
  filling: { label: '灌装机', color: '#38bdf8' },
  capping: { label: '旋盖机', color: '#60a5fa' },
  labeling: { label: '贴标机', color: '#818cf8' },
  packaging: { label: '装箱码垛', color: '#c084fc' },
  conveyor: { label: '输送线', color: '#94a3b8' },
  cip: { label: 'CIP 清洗站', color: '#f472b6' },
  tank: { label: '储罐 / 调配罐', color: '#cbd5e1' },
  pump: { label: '泵', color: '#2dd4bf' },
  robot: { label: '机器人', color: '#fb923c' },
  chiller: { label: '制冷机组', color: '#4ade80' },
  boiler: { label: '锅炉', color: '#f87171' },
  compressor: { label: '空压机', color: '#fbbf24' },
};

const UNKNOWN_TYPE: DeviceTypeInfo = { label: '设备', color: '#94a3b8' };

export function getDeviceTypeInfo(type: string): DeviceTypeInfo {
  return DEVICE_TYPES[type] ?? UNKNOWN_TYPE;
}

/** 新增设备表单里的类型下拉项（顺序固定，网关排最后） */
export const DEVICE_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  'temperature_humidity',
  'hvac',
  'light',
  'meter',
  'filling',
  'capping',
  'labeling',
  'packaging',
  'conveyor',
  'cip',
  'tank',
  'pump',
  'robot',
  'chiller',
  'boiler',
  'compressor',
  'gateway',
].map((value) => ({ value, label: DEVICE_TYPES[value]?.label ?? value }));

/** 颜色转为 Three 需要的十六进制数字 */
export function deviceTypeColor(type: string): number {
  return Number.parseInt(getDeviceTypeInfo(type).color.slice(1), 16);
}

export interface MetricMeta {
  label: string;
  unit?: string;
  digits?: number;
  format?: (value: MetricValue) => string;
}

export const METRIC_META: Record<string, MetricMeta> = {
  temperature: { label: '温度', unit: '°C', digits: 1 },
  humidity: { label: '湿度', unit: '%', digits: 0 },
  status: { label: '状态' },
  power: { label: '开关', format: (value) => (value ? '开启' : '关闭') },
  mode: { label: '运行模式' },
  targetTemp: { label: '目标温度', unit: '°C', digits: 0 },
  fan: { label: '风速' },
  brightness: { label: '亮度', unit: '%', digits: 0 },
  activePower: { label: '实时功率', unit: 'kW', digits: 2 },
  energyToday: { label: '今日用电', unit: 'kWh', digits: 1 },
  onlineCount: { label: '在线设备', unit: '台', digits: 0 },
  signal: { label: '信号强度', unit: 'dBm', digits: 0 },
  uptimeMin: { label: '运行时长', unit: '分钟', digits: 0 },
  // ---- 食品饮料流程产线 ----
  flow: { label: '瞬时流量', unit: 'm³/h', digits: 1 },
  totalFlow: { label: '累计流量', unit: 'm³', digits: 1 },
  level: { label: '液位', unit: '%', digits: 0 },
  pressure: { label: '压力', unit: 'MPa', digits: 2 },
  conductivity: { label: '电导率', unit: 'μS/cm', digits: 0 },
  brix: { label: '糖度', unit: '°Bx', digits: 1 },
  speed: { label: '线速', unit: 'm/min', digits: 1 },
  capacity: { label: '产能', unit: '瓶/时', digits: 0 },
  output: { label: '产量', unit: '箱', digits: 0 },
  opening: { label: '开度', unit: '%', digits: 0 },
  current: { label: '电流', unit: 'A', digits: 1 },
  stage: { label: '清洗阶段' },
  setTemp: { label: '设定温度', unit: '°C', digits: 1 },
  steamPressure: { label: '蒸汽压力', unit: 'MPa', digits: 2 },
  airPressure: { label: '排气压力', unit: 'MPa', digits: 2 },
  runHours: { label: '连续运行', unit: '小时', digits: 0 },
};

export function metricLabel(key: string): string {
  return METRIC_META[key]?.label ?? key;
}

export function formatMetric(key: string, value: MetricValue): string {
  const meta = METRIC_META[key];
  if (meta?.format) return meta.format(value);
  if (typeof value === 'number') {
    const text = value.toFixed(meta?.digits ?? 0);
    return meta?.unit ? `${text} ${meta.unit}` : text;
  }
  if (typeof value === 'boolean') return value ? '是' : '否';
  return meta?.unit ? `${value} ${meta.unit}` : String(value);
}

/** 设备列表里显示的一行摘要 */
export function summarizeDevice(device: TfDevice, event: TelemetryEvent | undefined): string {
  if (!event) return '等待数据…';
  const metrics = event.metrics;
  const show = (key: string): string =>
    key in metrics && metrics[key] !== undefined ? formatMetric(key, metrics[key]) : '—';

  switch (device.type) {
    case 'temperature_humidity':
      return `${show('temperature')} | ${show('humidity')}`;
    case 'hvac':
      return `${show('status')} | 目标 ${show('targetTemp')}`;
    case 'light':
      return `${show('power')} | 亮度 ${show('brightness')}`;
    case 'meter':
      return `${show('activePower')} | ${show('energyToday')}`;
    case 'gateway':
      return `${show('onlineCount')} 在线 | ${show('signal')}`;
    case 'filling':
      return `${show('capacity')} | ${show('level')} 料位 | ${show('status')}`;
    case 'capping':
      return `${show('capacity')} | ${show('status')}`;
    case 'labeling':
      return `${show('speed')} | ${show('status')}`;
    case 'packaging':
      return `${show('output')} 箱 | ${show('status')}`;
    case 'conveyor':
      return `${show('speed')} | ${show('status')}`;
    case 'cip':
      return `${show('stage')} | ${show('conductivity')}`;
    case 'tank':
      return `${show('level')} 液位 | ${show('temperature')}`;
    case 'pump':
      return `${show('flow')} | ${show('current')}`;
    case 'robot':
      return `${show('output')} 箱 | ${show('status')}`;
    case 'chiller':
      return `${show('temperature')} | 设定 ${show('setTemp')}`;
    case 'boiler':
      return `${show('steamPressure')} | ${show('temperature')}`;
    case 'compressor':
      return `${show('airPressure')} | ${show('current')}`;
    default:
      return show('status');
  }
}
