import { byId } from '../shared/dom';
import { getDeviceTypeInfo } from '../domains/iot/device-types';
import type { DevicePowerStore } from '../domains/iot/device-power';
import type { TfDevice } from '../domains/iot/types';

interface RemoteRow {
  root: HTMLLIElement;
  state: HTMLElement;
  toggle: HTMLButtonElement;
}

export interface DevicePanelOptions {
  /** 列表节点 id */
  listId: string;
  /** 计数节点 id，可选 */
  countId?: string;
  /** 开关的无障碍标签前缀 */
  label: string;
}

/**
 * 侧栏设备开关面板：本站点自有设备与远程设备各挂一个实例。
 * 写的是全站共享的 DevicePowerStore，所以和大厦里的现场开关、三维点位永远一致。
 */
export class RemoteDevicePanel {
  private readonly rows = new Map<string, RemoteRow>();
  private readonly devices = new Map<string, TfDevice>();
  private readonly power: DevicePowerStore;
  private readonly listEl: HTMLElement | null;
  private readonly countEl: HTMLElement | null;
  private readonly label: string;
  private readonly unsubscribe: () => void;

  constructor(devices: readonly TfDevice[], power: DevicePowerStore, options: DevicePanelOptions) {
    this.power = power;
    this.listEl = byId(options.listId);
    this.countEl = options.countId ? byId(options.countId) : null;
    this.label = options.label;
    for (const device of devices) this.devices.set(device.id, device);
    this.build(devices);
    this.unsubscribe = power.subscribe((deviceId) => this.sync(deviceId));
    this.sync(null);
  }

  dispose(): void {
    this.unsubscribe();
    this.listEl?.replaceChildren();
    this.rows.clear();
  }

  /** 设备清单变化（新增 / 删除）后重建行 */
  setDevices(devices: readonly TfDevice[]): void {
    this.devices.clear();
    for (const device of devices) this.devices.set(device.id, device);
    this.build(devices);
    this.sync(null);
  }

  private build(devices: readonly TfDevice[]): void {
    if (!this.listEl) return;
    this.listEl.replaceChildren();

    for (const device of devices) {
      const info = getDeviceTypeInfo(device.type);
      const item = document.createElement('li');
      item.className = 'remote-item';
      item.dataset.id = device.id;

      const body = document.createElement('span');
      body.className = 'remote-item__body';
      const name = document.createElement('span');
      name.className = 'remote-item__name';
      name.textContent = device.name;
      const meta = document.createElement('span');
      meta.className = 'remote-item__meta';
      meta.textContent = `${info.label} | ${device.floor}`;
      body.append(name, meta);

      const state = document.createElement('span');
      state.className = 'remote-item__state';

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'switch';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-label', `${this.label} ${device.name}`);
      toggle.addEventListener('click', () => this.power.toggle(device.id));

      item.append(body, state, toggle);
      this.listEl.append(item);
      this.rows.set(device.id, { root: item, state, toggle });
    }
  }

  private sync(deviceId: string | null): void {
    const ids = deviceId ? [deviceId] : [...this.rows.keys()];
    for (const id of ids) {
      const row = this.rows.get(id);
      if (!row) continue;
      const on = this.power.isOn(id);
      row.toggle.setAttribute('aria-checked', on ? 'true' : 'false');
      row.state.textContent = on ? '开启' : '关闭';
      row.root.classList.toggle('is-off', !on);
    }
    if (this.countEl) {
      const on = [...this.devices.keys()].filter((id) => this.power.isOn(id)).length;
      this.countEl.textContent = `${on}/${this.devices.size}`;
    }
  }
}
