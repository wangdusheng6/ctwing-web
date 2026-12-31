/**
 * 设备开关状态：全站共享的一份真值。
 *
 * 城堡站点据此做「远程开关」，通服大厦站点据此做「现场开关」，
 * 两边读写同一个 store，所以从城堡按一下，在大厦里看到的也是同一个状态。
 * 状态落在 localStorage，刷新后不丢。
 */

export type PowerListener = (deviceId: string | null) => void;

const STORAGE_KEY = 'wanlon.device-power.v1';

export class DevicePowerStore {
  private readonly state = new Map<string, boolean>();
  private readonly listeners = new Set<PowerListener>();

  constructor(devices: readonly { id: string }[]) {
    const saved = readSaved();
    for (const device of devices) {
      this.state.set(device.id, saved[device.id] ?? true);
    }
  }

  isOn(id: string): boolean {
    return this.state.get(id) ?? true;
  }

  /** 运行时新增设备：补登一份默认开启的状态，已存在的不动 */
  register(devices: readonly { id: string }[]): void {
    const saved = readSaved();
    let changed = false;
    for (const device of devices) {
      if (this.state.has(device.id)) continue;
      this.state.set(device.id, saved[device.id] ?? true);
      changed = true;
    }
    if (changed) this.persist();
  }

  /** 设备被删掉后清掉它的开关记录 */
  forget(id: string): void {
    if (this.state.delete(id)) this.persist();
  }

  /** 已开启的设备数 */
  get onCount(): number {
    let count = 0;
    for (const on of this.state.values()) {
      if (on) count += 1;
    }
    return count;
  }

  setOn(id: string, on: boolean): void {
    if (!this.state.has(id) || this.isOn(id) === on) return;
    this.state.set(id, on);
    this.persist();
    this.emit(id);
  }

  toggle(id: string): void {
    this.setOn(id, !this.isOn(id));
  }

  subscribe(listener: PowerListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(deviceId: string | null): void {
    for (const listener of this.listeners) listener(deviceId);
  }

  private persist(): void {
    const dump: Record<string, boolean> = {};
    for (const [id, on] of this.state) dump[id] = on;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(dump));
    } catch {
      // 隐私模式下写不进去也不影响本次会话
    }
  }
}

function readSaved(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}
