import type { DevicePowerStore } from './device-power';
import type {
  MetricValue,
  TelemetryEvent,
  TelemetryListener,
  TelemetrySource,
  TfDevice,
} from './types';

/**
 * Mock 遥测数据源：按设备类型生成有轻微波动的模拟值。
 * 页面只依赖 TelemetrySource 接口，后续替换成 AEP 后端 WebSocket 数据源即可。
 *
 * 设备被关掉时按「断电」上报：在线为 false，指标退到停机值，
 * 这样开关一动，设备清单、详情面板、顶部在线数会同时跟着变。
 */
export class MockTelemetrySource implements TelemetrySource {
  private timer: number | undefined;
  private readonly energy = new Map<string, number>();
  private readonly startAt = Date.now();
  private listener: TelemetryListener | null = null;

  constructor(
    private devices: readonly TfDevice[],
    private readonly power: DevicePowerStore,
  ) {}

  /** 设备清单变化（新增 / 删除）后换一份，并立刻补一帧 */
  setDevices(devices: readonly TfDevice[]): void {
    this.devices = devices;
    this.refresh();
  }

  start(listener: TelemetryListener): void {
    this.listener = listener;
    this.emitAll(listener);
    this.timer = window.setInterval(() => this.emitAll(listener), 3000);
  }

  stop(): void {
    this.listener = null;
    if (this.timer !== undefined) {
      window.clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** 开关一变就立刻补一帧，不用等下一个 3 秒周期 */
  refresh(): void {
    const listener = this.listener;
    if (!listener) return;
    const now = Date.now();
    for (const device of this.devices) listener(this.nextEvent(device, now));
  }

  private emitAll(listener: TelemetryListener): void {
    const now = Date.now();
    for (const device of this.devices) {
      listener(this.nextEvent(device, now));
    }
  }

  private nextEvent(device: TfDevice, now: number): TelemetryEvent {
    const seconds = (now - this.startAt) / 1000;
    const wave = Math.sin(seconds / 9 + this.seed(device.id) * 6);
    const noise = Math.random() - 0.5;
    const on = this.power.isOn(device.id);

    if (!on) {
      return {
        deviceId: device.id,
        ts: now,
        online: false,
        metrics: this.offMetrics(device, now),
        simulated: true,
      };
    }

    let metrics: Record<string, MetricValue>;

    switch (device.type) {
      case 'temperature_humidity':
        metrics = {
          status: '正常',
          temperature: Number((24.2 + wave * 0.8 + noise * 0.3).toFixed(1)),
          humidity: Math.round(51 + wave * 3 + noise * 1.5),
        };
        break;
      case 'hvac':
        metrics = {
          status: '运行中',
          power: true,
          mode: Math.floor(seconds / 40 + this.seed(device.id) * 4) % 2 === 0 ? '自动' : '制冷',
          targetTemp: 24,
          fan: '中速',
        };
        break;
      case 'light':
        metrics = {
          status: '正常',
          power: true,
          brightness: Math.round(78 + wave * 8),
        };
        break;
      case 'meter': {
        const previous = this.energy.get(device.id) ?? 78 + this.seed(device.id) * 30;
        const next = previous + 0.02 + Math.random() * 0.03;
        this.energy.set(device.id, next);
        metrics = {
          status: '正常',
          activePower: Number((12.4 + wave * 1.8 + noise * 0.8).toFixed(2)),
          energyToday: Number(next.toFixed(1)),
        };
        break;
      }
      case 'gateway':
        metrics = {
          status: '在线',
          onlineCount: this.power.onCount,
          signal: Math.round(-62 + wave * 3),
          uptimeMin: 1320 + Math.floor(seconds / 60),
        };
        break;
      // ---- 食品饮料流程产线：数值按工序合理性给区间，波动只做小幅正弦 ----
      case 'filling':
        metrics = {
          status: '运行中',
          capacity: Math.round(12000 + wave * 380),
          level: Math.round(68 + wave * 6),
          pressure: Number((0.24 + wave * 0.02).toFixed(2)),
          output: Math.round(seconds * 3.2),
        };
        break;
      case 'capping':
        metrics = {
          status: '运行中',
          capacity: Math.round(12000 + wave * 260),
          current: Number((6.8 + wave * 0.4).toFixed(1)),
        };
        break;
      case 'labeling':
        metrics = {
          status: '运行中',
          speed: Number((24 + wave * 1.2).toFixed(1)),
          output: Math.round(seconds * 3.1),
        };
        break;
      case 'packaging':
        metrics = {
          status: '运行中',
          output: Math.round(seconds * 0.26),
          speed: Number((18 + wave * 0.8).toFixed(1)),
        };
        break;
      case 'conveyor':
        metrics = {
          status: '运行中',
          speed: Number((26 + wave * 0.6).toFixed(1)),
          current: Number((3.2 + wave * 0.2).toFixed(1)),
        };
        break;
      case 'cip': {
        const cycle = Math.floor(seconds / 25 + this.seed(device.id) * 3) % 4;
        metrics = {
          status: '运行中',
          stage: ['预洗', '碱洗', '中间冲洗', '终洗'][cycle] ?? '终洗',
          temperature: Number((78 + wave * 2).toFixed(1)),
          conductivity: Math.round(1850 + wave * 60),
          flow: Number((18.4 + wave * 0.9).toFixed(1)),
        };
        break;
      }
      case 'tank':
        metrics = {
          status: '正常',
          level: Math.round(62 + wave * 9),
          temperature: Number((12.4 + wave * 0.6).toFixed(1)),
          pressure: Number((0.06 + wave * 0.005).toFixed(2)),
        };
        break;
      case 'pump':
        metrics = {
          status: '运行中',
          flow: Number((22.6 + wave * 1.1).toFixed(1)),
          current: Number((11.2 + wave * 0.6).toFixed(1)),
          pressure: Number((0.32 + wave * 0.02).toFixed(2)),
        };
        break;
      case 'robot':
        metrics = {
          status: '运行中',
          output: Math.round(seconds * 0.24),
          speed: Number((1.8 + wave * 0.1).toFixed(1)),
        };
        break;
      case 'chiller':
        metrics = {
          status: '制冷中',
          temperature: Number((3.8 + wave * 0.5).toFixed(1)),
          setTemp: 4.0,
          current: Number((26.5 + wave * 1.4).toFixed(1)),
        };
        break;
      case 'boiler':
        metrics = {
          status: '运行中',
          steamPressure: Number((0.78 + wave * 0.03).toFixed(2)),
          temperature: Number((182 + wave * 4).toFixed(1)),
          runHours: 1820 + Math.floor(seconds / 3600),
        };
        break;
      case 'compressor':
        metrics = {
          status: '运行中',
          airPressure: Number((0.72 + wave * 0.02).toFixed(2)),
          current: Number((38.2 + wave * 1.8).toFixed(1)),
        };
        break;
      default:
        metrics = { status: '正常' };
        break;
    }

    return {
      deviceId: device.id,
      ts: now,
      online: true,
      metrics,
      simulated: true,
    };
  }

  /** 断电后的指标：保留字段结构，值退到停机态，面板不会闪成空白 */
  private offMetrics(device: TfDevice, now: number): Record<string, MetricValue> {
    switch (device.type) {
      case 'temperature_humidity':
        return { status: '已断电' };
      case 'hvac':
        return { status: '已停止', power: false, mode: '待机', targetTemp: 24, fan: '停' };
      case 'light':
        return { status: '已关闭', power: false, brightness: 0 };
      case 'meter':
        return {
          status: '待机',
          activePower: 0,
          energyToday: Number((this.energy.get(device.id) ?? 90).toFixed(1)),
        };
      case 'gateway':
        return {
          status: '已断电',
          onlineCount: 0,
          signal: 0,
          uptimeMin: Math.floor((now - this.startAt) / 60000),
        };
      default:
        return { status: '已断电' };
    }
  }

  private seed(id: string): number {
    let hash = 0;
    for (const char of id) {
      hash = (hash * 31 + char.charCodeAt(0)) % 997;
    }
    return hash / 997;
  }
}
