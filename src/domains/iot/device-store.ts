import { apiUrl } from '../../shared/api-base';
import { fetchTfDevices } from './device-registry';
import type { DevicePlatformInfo, DevicePoint, TfDevice } from './types';

/**
 * 设备清单的单一真源。
 *
 * 设备来源有两处：
 * 1. Blender 导出的锚点清单（public/config/tf-district.devices.json），只读；
 * 2. 页面里新增 / 删除的结果，需要落盘。
 *
 * 落盘有两种模式：
 * - bridge：本机跑着 server/ctwing-bridge.mjs，增删写到服务端 JSON，并顺带同步到天翼
 *   CTWing 平台。多人访问看到的是同一份清单。
 * - local：纯静态部署、桥接服务不在线时退回 localStorage，只影响当前浏览器，
 *   界面上会明确标注「仅本地」，不会假装已经进了平台。
 */

export type StorageMode = 'bridge' | 'local';

export interface PlatformStatus {
  /** 桥接服务是否在线 */
  bridge: boolean;
  /** 桥接服务有没有配好 AppKey / AppSecret / ProductID */
  configured: boolean;
  baseUrl: string;
  productId: string;
  /** 每个站点实际用的产品（工厂站是独立产品） */
  products?: Record<string, string>;
  mode: StorageMode;
}

export interface DeviceStoreSnapshot {
  devices: TfDevice[];
  platform: PlatformStatus;
}

export interface AddDeviceResult {
  device: TfDevice;
  platform?: { state: DevicePlatformInfo['state']; message?: string };
  /** 是否真的写到了服务端 */
  persisted: boolean;
}

export interface RemoveDeviceResult {
  ok: boolean;
  persisted: boolean;
  platform?: { state: DevicePlatformInfo['state']; message?: string };
  error?: string;
}

export interface MoveDeviceResult {
  ok: boolean;
  /** 是否真的写到了服务端 */
  persisted: boolean;
  error?: string;
}

type StoreListener = (snapshot: DeviceStoreSnapshot) => void;

const LOCAL_KEY = 'wanlon.tf.devices.v1';
const REQUEST_TIMEOUT = 6000;

interface LocalState {
  extra: TfDevice[];
  removedBaseIds: string[];
  /** 拖动改过的点位：id → Three 坐标，锚点设备也能挪 */
  positions: Record<string, DevicePoint>;
}

interface BridgeDevicesResponse {
  devices?: TfDevice[];
  removedBaseIds?: string[];
  positions?: Record<string, DevicePoint>;
  /** 锚点设备在平台上的登记结果：anchorId → 平台信息 */
  anchors?: Record<string, Partial<DevicePlatformInfo>>;
  ctwing?: { configured?: boolean; baseUrl?: string; productId?: string; products?: Record<string, string> };
}

interface BridgeAddResponse {
  device?: TfDevice;
  platform?: { state?: DevicePlatformInfo['state']; message?: string };
  error?: string;
}

interface BridgeRemoveResponse {
  ok?: boolean;
  platform?: { state?: DevicePlatformInfo['state']; message?: string };
  error?: string;
}

interface BridgeMoveResponse {
  ok?: boolean;
  position?: DevicePoint;
  error?: string;
}

const DEFAULT_PLATFORM: PlatformStatus = {
  bridge: false,
  configured: false,
  baseUrl: '',
  productId: '',
  mode: 'local',
};

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const response = await fetch(input, {
      ...init,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export class DeviceStore {
  private baseDevices: TfDevice[] = [];
  private extraDevices: TfDevice[] = [];
  /** 锚点设备在平台上的登记结果（anchorId → 平台信息），桥接在线时才有 */
  private anchorPlatform: Record<string, DevicePlatformInfo> = {};
  private readonly removedBaseIds = new Set<string>();
  /** 拖动过的点位覆盖（id → Three 坐标）：锚点设备也能挪，源文件不动 */
  private readonly positions = new Map<string, DevicePoint>();
  private readonly listeners = new Set<StoreListener>();
  private platform: PlatformStatus = { ...DEFAULT_PLATFORM };
  private ready = false;

  /** 读模型锚点 + 读远端/本地增删记录；桥接服务不可用不算错误，自动降级 */
  async init(): Promise<void> {
    this.baseDevices = await fetchTfDevices().catch((error: unknown) => {
      console.warn('[devices] 锚点清单加载失败', error);
      return [] as TfDevice[];
    });
    await this.loadPersisted();
    this.ready = true;
    this.emit();
  }

  get isReady(): boolean {
    return this.ready;
  }

  list(site?: string): TfDevice[] {
    const removed = this.removedBaseIds;
    const all = [
      ...this.baseDevices.filter((device) => !removed.has(device.id)),
      ...this.extraDevices,
    ];
    const scoped = site ? all.filter((device) => deviceSite(device) === site) : all;
    return scoped.map((device) => this.withPosition(device));
  }

  /**
   * 补进站点自带的固定设备（城堡那 5 台）。
   * 补进来之后就和模型锚点设备一样：算进本站设备数量、可以拖动、也可以隐藏，
   * 这样面板上的数字与场上点位始终是同一份清单。
   */
  seedBase(devices: readonly TfDevice[]): void {
    let changed = false;
    for (const device of devices) {
      if (this.baseDevices.some((item) => item.id === device.id)) continue;
      this.baseDevices = [...this.baseDevices, device];
      changed = true;
    }
    if (changed) this.emit();
  }

  get status(): PlatformStatus {
    return this.platform;
  }

  isBaseDevice(id: string): boolean {
    return this.baseDevices.some((device) => device.id === id);
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    if (this.ready) listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  snapshot(site?: string): DeviceStoreSnapshot {
    return { devices: this.list(site), platform: this.platform };
  }

  /** 新增设备：先落盘，再尝试同步到平台；平台失败不影响本地可用 */
  async add(device: TfDevice, syncToPlatform: boolean): Promise<AddDeviceResult> {
    const withDefaults: TfDevice = {
      ...device,
      source: device.source ?? 'manual',
      createdAt: device.createdAt ?? Date.now(),
    };

    if (this.platform.mode === 'bridge') {
      try {
        const result = await requestJson<BridgeAddResponse>(apiUrl('/api/devices'), {
          method: 'POST',
          body: JSON.stringify({ device: withDefaults, sync: syncToPlatform }),
        });
        if (result.error) throw new Error(result.error);
        const saved = result.device ?? withDefaults;
        this.extraDevices = [...this.extraDevices, saved];
        this.emit();
        return { device: saved, platform: result.platform as AddDeviceResult['platform'], persisted: true };
      } catch (error) {
        // 桥接掉线时退回本地，别让用户白填一遍表单
        console.warn('[devices] 服务端写入失败，改存本地', error);
        this.platform = { ...this.platform, mode: 'local', bridge: false };
      }
    }

    const local: TfDevice = { ...withDefaults, platform: undefined };
    this.extraDevices = [...this.extraDevices, local];
    this.persistLocal();
    this.emit();
    return { device: local, persisted: false };
  }

  /** 删除设备：模型锚点记进 removedBaseIds，自建设备直接移除；有平台 deviceId 的同步删平台设备 */
  async remove(id: string): Promise<RemoveDeviceResult> {
    if (this.platform.mode === 'bridge') {
      try {
        const result = await requestJson<BridgeRemoveResponse>(apiUrl(`/api/devices/${encodeURIComponent(id)}`), {
          method: 'DELETE',
        });
        if (result.error) throw new Error(result.error);
        this.applyRemoval(id);
        this.emit();
        return {
          ok: result.ok !== false,
          persisted: true,
          platform: result.platform as RemoveDeviceResult['platform'],
        };
      } catch (error) {
        console.warn('[devices] 服务端删除失败，改为本地隐藏', error);
        this.platform = { ...this.platform, mode: 'local', bridge: false };
      }
    }

    this.applyRemoval(id);
    this.persistLocal();
    this.emit();
    return { ok: true, persisted: false };
  }

  /** 重新连一次桥接服务（配置好凭据后不用刷新页面） */
  async reconnect(): Promise<PlatformStatus> {
    await this.loadPersisted();
    this.emit();
    return this.platform;
  }

  /**
   * 拖动设备点位后落盘。
   * 只改位置，不碰平台：CTWing 侧没有楼内坐标概念，同步过去的仍是同一台设备。
   */
  async move(id: string, point: DevicePoint): Promise<MoveDeviceResult> {
    const next: DevicePoint = { x: point.x, y: point.y, z: point.z };

    if (this.platform.mode === 'bridge') {
      try {
        const result = await requestJson<BridgeMoveResponse>(
          apiUrl(`/api/devices/${encodeURIComponent(id)}/position`),
          { method: 'POST', body: JSON.stringify({ position: next }) },
        );
        if (result.error) throw new Error(result.error);
        this.positions.set(id, result.position ?? next);
        this.emit();
        return { ok: true, persisted: true };
      } catch (error) {
        console.warn('[devices] 位置写服务端失败，改存本地', error);
        this.platform = { ...this.platform, mode: 'local', bridge: false };
      }
    }

    this.positions.set(id, next);
    this.persistLocal();
    this.emit();
    return { ok: true, persisted: false };
  }

  // ---------- 内部 ----------

  /** 把拖动覆盖套到设备上（Three 坐标为准，Blender 由它换算） */
  private withPosition(device: TfDevice): TfDevice {
    const anchor = device.platform ? null : this.anchorPlatform[device.id];
    const withPlatform = anchor ? { ...device, platform: anchor } : device;
    const point = this.positions.get(device.id);
    if (!point) return withPlatform;
    return {
      ...withPlatform,
      three: { ...point },
      blender: { x: point.x, y: -point.z, z: point.y },
    };
  }

  private applyRemoval(id: string): void {
    if (this.isBaseDevice(id)) {
      this.removedBaseIds.add(id);
      return;
    }
    this.extraDevices = this.extraDevices.filter((device) => device.id !== id);
  }

  private async loadPersisted(): Promise<void> {
    try {
      const health = await requestJson<{
        ok?: boolean;
        ctwing?: { configured?: boolean; baseUrl?: string; productId?: string; products?: Record<string, string> };
      }>(apiUrl('/api/health'));
      if (!health.ok) throw new Error('桥接服务未就绪');

      const data = await requestJson<BridgeDevicesResponse>(apiUrl('/api/devices'));
      this.extraDevices = Array.isArray(data.devices) ? data.devices : [];
      this.removedBaseIds.clear();
      for (const id of data.removedBaseIds ?? []) this.removedBaseIds.add(id);
      this.positions.clear();
      for (const [id, point] of Object.entries(data.positions ?? {})) {
        if (isDevicePoint(point)) this.positions.set(id, { ...point });
      }
      this.anchorPlatform = {};
      for (const [id, info] of Object.entries(data.anchors ?? {})) {
        if (!info || info.state !== 'synced' || !info.deviceId) continue;
        this.anchorPlatform[id] = { provider: 'ctwing', ...info } as DevicePlatformInfo;
      }
      this.platform = {
        bridge: true,
        configured: Boolean(data.ctwing?.configured ?? health.ctwing?.configured),
        baseUrl: data.ctwing?.baseUrl ?? health.ctwing?.baseUrl ?? '',
        productId: data.ctwing?.productId ?? health.ctwing?.productId ?? '',
        products: data.ctwing?.products ?? health.ctwing?.products ?? {},
        mode: 'bridge',
      };
      return;
    } catch {
      // 静态部署就是常态，不用打日志
    }

    const local = readLocal();
    this.extraDevices = local.extra;
    this.anchorPlatform = {};
    this.removedBaseIds.clear();
    for (const id of local.removedBaseIds) this.removedBaseIds.add(id);
    this.positions.clear();
    for (const [id, point] of Object.entries(local.positions)) this.positions.set(id, { ...point });
    this.platform = { ...DEFAULT_PLATFORM };
  }

  private persistLocal(): void {
    const state: LocalState = {
      extra: this.extraDevices,
      removedBaseIds: [...this.removedBaseIds],
      positions: Object.fromEntries(this.positions),
    };
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
    } catch {
      // 隐私模式下写不进去也不影响本次会话
    }
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}

/** 设备归属站点：锚点清单里的老数据没有 site 字段，一律算通服大厦 */
export function deviceSite(device: TfDevice): string {
  return device.site ?? 'tf';
}

function isDevicePoint(value: unknown): value is DevicePoint {  const point = value as Partial<DevicePoint> | null;
  return Boolean(
    point &&
      Number.isFinite(point.x) &&
      Number.isFinite(point.y) &&
      Number.isFinite(point.z),
  );
}

function readLocal(): LocalState {
  const empty: LocalState = { extra: [], removedBaseIds: [], positions: {} };
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<LocalState>;
    const extra = Array.isArray(parsed.extra)
      ? parsed.extra.filter((device): device is TfDevice => Boolean(device?.id && device?.type))
      : [];
    const removedBaseIds = Array.isArray(parsed.removedBaseIds)
      ? parsed.removedBaseIds.filter((id): id is string => typeof id === 'string')
      : [];
    const positions: Record<string, DevicePoint> = {};
    for (const [id, point] of Object.entries(parsed.positions ?? {})) {
      if (isDevicePoint(point)) positions[id] = { x: point.x, y: point.y, z: point.z };
    }
    return { extra, removedBaseIds, positions };
  } catch {
    return empty;
  }
}

