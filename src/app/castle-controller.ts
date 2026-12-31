import { Group } from 'three';
import { DeviceMarkers } from '../domains/three/iot/device-markers';
import { MockTelemetrySource } from '../domains/iot/mock-telemetry';
import type { DevicePowerStore } from '../domains/iot/device-power';
import type { TelemetryEvent, TfDevice } from '../domains/iot/types';
import { byId, setText } from '../shared/dom';
import { SITES } from './sites';

/**
 * 城堡自有设备控制器：复用通服大厦的点位标记与共享电源库。
 *
 * 5 台设备都落在主楼里现成的两个房间（大厅 / 娃娃屋客厅）内，
 * 不再沿平台外圈自适应排布。
 *
 * 遥测与通服大厦共用同一个 Mock 数据源：顶部指标卡（设备总数 / 在线 / 平均温度 / 实时功率）
 * 和侧栏开关写的是同一份 DevicePowerStore，关掉设备立刻按断电上报。
 */
export class CastleDeviceController {
  private readonly markers: DeviceMarkers | null;
  private readonly devices: readonly TfDevice[];
  private readonly power: DevicePowerStore;
  private readonly root: Group;
  private readonly feed: MockTelemetrySource;
  private readonly events = new Map<string, TelemetryEvent>();
  private readonly unsubscribe: () => void;

  /**
   * withMarkers = false 时只跑遥测与指标卡：城堡那 5 台设备已经登记进 DeviceStore，
   * 点位交给 SiteDeviceController 统一渲染（免得同一房间出现两套点位）。
   */
  constructor(
    root: Group,
    devices: readonly TfDevice[],
    power: DevicePowerStore,
    withMarkers = true,
  ) {
    this.root = root;
    this.devices = devices;
    this.power = power;

    this.markers = withMarkers ? new DeviceMarkers(devices) : null;
    if (this.markers) {
      // 房间只有十几米：点位整体缩到 0.55，光环才不会顶满一屋子
      this.markers.setScale(0.55);
      this.root.add(this.markers.root);
      this.place();
      for (const device of devices) {
        this.markers.setPower(device.id, this.power.isOn(device.id));
      }
    }

    this.feed = new MockTelemetrySource(devices, power);
    this.feed.start((event) => this.onTelemetry(event));
    this.updateStats();

    this.unsubscribe = this.power.subscribe((deviceId) => this.onPowerChange(deviceId));
  }

  /** 点位呼吸动画；time 为毫秒 */
  update(time: number): void {
    this.markers?.update(time);
  }

  dispose(): void {
    this.feed.stop();
    this.unsubscribe();
    if (this.markers) this.root.remove(this.markers.root);
  }

  /** 城堡设备就摆在主楼里现成的两个房间里（大厅 / 娃娃屋客厅），不再沿平台外围悬空排一圈 */
  private place(): void {
    if (!this.markers) return;
    const rooms = SITES.castle.deviceFloor?.rooms ?? [];
    const hall = rooms.find((room) => room.label.includes('大厅'));
    const studio = rooms.find((room) => room.label.includes('娃娃屋'));
    if (!hall || !studio) return;

    // 模型局部坐标：x 东、z 南。大厅里避开娃娃屋占地（9 × 7.84 m），娃娃屋客厅里就摆在屋内地面上
    const hallSlots: [number, number][] = [
      [hall.center[0] + 6.0, hall.center[1] - 6.2],
      [hall.center[0] - 5.5, hall.center[1] + 7.3],
      [hall.center[0] + 6.0, hall.center[1] + 6.8],
    ];
    const studioSlots: [number, number][] = [
      [studio.center[0] - 1.6, studio.center[1] + 1.2],
      [studio.center[0] + 1.5, studio.center[1] - 1.3],
    ];

    let hallIndex = 0;
    let studioIndex = 0;
    for (const device of this.devices) {
      const insideStudio = device.id === 'castle_light_courtyard' || device.id === 'castle_sensor';
      const slot = insideStudio
        ? studioSlots[studioIndex++ % studioSlots.length]
        : hallSlots[hallIndex++ % hallSlots.length];
      const floorY = insideStudio ? studio.floor : hall.floor;
      const group = this.markers.getMarker(device.id);
      if (!group) continue;
      group.position.set(slot[0], floorY + 0.35, slot[1]);
    }
  }

  private onPowerChange(deviceId: string | null): void {
    const ids = deviceId ? [deviceId] : this.devices.map((device) => device.id);
    for (const id of ids) {
      this.markers?.setPower(id, this.power.isOn(id));
    }
    // 开关一变立刻补一帧遥测，指标卡不用等下一个 3 秒周期
    this.feed.refresh();
  }

  private onTelemetry(event: TelemetryEvent): void {
    this.events.set(event.deviceId, event);
    this.updateStats();
  }

  /** 顶部指标卡：设备总数 / 在线设备 / 平均温度 / 实时功率 */
  private updateStats(): void {
    const online = [...this.events.values()].filter((event) => event.online).length;
    const temperatures = this.devices
      .filter((device) => device.type === 'temperature_humidity')
      .map((device) => this.events.get(device.id)?.metrics.temperature)
      .filter((value): value is number => typeof value === 'number');
    const powers = this.devices
      .filter((device) => device.type === 'meter')
      .map((device) => this.events.get(device.id)?.metrics.activePower)
      .filter((value): value is number => typeof value === 'number');

    setText(byId('castleStatTotal'), String(this.devices.length));
    setText(byId('castleStatOnline'), `${online}/${this.devices.length}`);
    setText(
      byId('castleStatTemp'),
      temperatures.length
        ? `${(temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length).toFixed(1)} °C`
        : '—',
    );
    setText(
      byId('castleStatPower'),
      powers.length ? `${powers.reduce((sum, value) => sum + value, 0).toFixed(2)} kW` : '—',
    );
  }
}
