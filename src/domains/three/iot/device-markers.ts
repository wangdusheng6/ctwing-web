import {
  AdditiveBlending,
  Box3,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  type Camera,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { deviceTypeColor } from '../../iot/device-types';
import type { TfDevice } from '../../iot/types';

/** 设备状态灯：小圆点，开关状态直接看颜色 */
const PIP_GEOMETRY = new SphereGeometry(0.32, 16, 12);
/** 定位光环：设备模型只有 0.2~0.9 m，靠这圈光环保证在片区视角也能找到 */
const RING_GEOMETRY = new TorusGeometry(3.1, 0.28, 8, 28);
/** 拾取用的透明球：状态灯太小不好点，放大到约 2.2 m 方便点选与拖动 */
const HIT_GEOMETRY = new SphereGeometry(2.2, 12, 8);
/** Blender 资产按真实尺寸（米）导出，11 楼视角要放大才能看清形态 */
const MODEL_SCALE = 4;

const MODEL_FILE: Record<TfDevice['type'], string> = {
  gateway: 'gateway.glb',
  hvac: 'hvac.glb',
  light: 'light.glb',
  meter: 'meter.glb',
  temperature_humidity: 'sensor.glb',
};

const OFF_COLOR = new Color(0x59636c);

/** 11 楼设备点位：Blender 低模 + 状态灯 + 呼吸光环，支持拾取、选中态与运行时增删 */
export class DeviceMarkers {
  readonly root = new Group();
  private readonly pips = new Map<string, Mesh>();
  private readonly rings = new Map<string, Mesh>();
  private readonly groups = new Map<string, Group>();
  private readonly devices = new Map<string, TfDevice>();
  /** 每种设备类型只加载一次 glb，新增设备时直接克隆 */
  private readonly scenes = new Map<string, Object3D>();
  private readonly loading = new Set<string>();
  private baseUrl = '';
  private selectedId: string | null = null;

  constructor(devices: readonly TfDevice[]) {
    this.root.name = 'TFDeviceMarkers';
    for (const device of devices) this.addVisual(device);
  }

  /** 按最新清单对齐：多退少补，点位与模型保持现有状态 */
  sync(devices: readonly TfDevice[]): void {
    const next = new Map(devices.map((device) => [device.id, device]));
    for (const id of [...this.groups.keys()]) {
      if (!next.has(id)) this.remove(id);
    }
    for (const [id, device] of next) {
      if (!this.groups.has(id)) {
        this.add(device);
      } else {
        this.devices.set(id, device);
        // 位置可能被拖过（或别人拖过），跟随清单真源
        this.setPosition(id, device.three);
      }
    }
  }

  /** 拖动时即时改点位：只挪 Three 分组，清单落盘由控制器负责 */
  setPosition(id: string, point: { x: number; y: number; z: number }): void {
    const group = this.groups.get(id);
    if (!group) return;
    group.position.set(point.x, point.y, point.z);
    const device = this.devices.get(id);
    if (device) this.devices.set(id, { ...device, three: { ...point } });
  }

  add(device: TfDevice): void {
    if (this.groups.has(device.id)) return;
    this.addVisual(device);
    void this.attachModel(device);
  }

  remove(id: string): void {
    const group = this.groups.get(id);
    if (!group) return;
    // 几何体是共享的，只销毁每个设备各自的材质（状态灯 / 光环 / 拾取球）
    group.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      const shared =
        mesh.geometry === PIP_GEOMETRY ||
        mesh.geometry === RING_GEOMETRY ||
        mesh.geometry === HIT_GEOMETRY;
      if (shared) (mesh.material as MeshBasicMaterial).dispose();
    });
    group.removeFromParent();
    this.groups.delete(id);
    this.pips.delete(id);
    this.rings.delete(id);
    this.devices.delete(id);
    if (this.selectedId === id) this.selectedId = null;
  }

  /**
   * 挂上 Blender 导出的设备低模。
   * baseUrl 传 public 根路径（如 `/`），模型按类型取 models/devices/*.glb。
   */
  async loadModels(baseUrl: string): Promise<void> {
    this.baseUrl = baseUrl;
    const types = new Set([...this.devices.values()].map((device) => device.type));
    await Promise.all([...types].map((type) => this.ensureScene(type)));
    for (const device of this.devices.values()) this.attachModel(device, false);
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    for (const [deviceId, pip] of this.pips) {
      pip.scale.setScalar(deviceId === id ? 1.6 : 1);
    }
    for (const [deviceId, ring] of this.rings) {
      (ring.material as MeshBasicMaterial).opacity = deviceId === id ? 1 : 0.6;
    }
  }

  /** 开关状态：关掉的设备状态灯与光环转灰，和厂房里的实物对得上 */
  setPower(id: string, on: boolean): void {
    const device = this.devices.get(id);
    if (!device) return;
    const color = on ? new Color(deviceTypeColor(device.type)) : OFF_COLOR.clone();
    const pip = this.pips.get(id);
    if (pip) (pip.material as MeshBasicMaterial).color.copy(color);
    const ring = this.rings.get(id);
    if (ring) {
      const material = ring.material as MeshBasicMaterial;
      material.color.copy(color);
      material.opacity = on ? 0.6 : 0.22;
    }
  }

  getMarker(id: string): Group | undefined {
    return this.groups.get(id);
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  /** 整体缩放点位（房间内景用得上：11 楼那套半径是按楼体尺度做的） */
  setScale(factor: number): void {
    for (const group of this.groups.values()) group.scale.setScalar(factor);
  }

  /** 呼吸动画；time 为毫秒 */
  update(time: number): void {
    for (const [deviceId, ring] of this.rings) {
      const base = deviceId === this.selectedId ? 1.2 : 0.85;
      const pulse = 1 + Math.sin(time / 700 + this.seed(deviceId) * 6.28) * 0.16;
      ring.scale.setScalar(base * pulse);
    }
  }

  pick(raycaster: Raycaster, ndc: Vector2, camera: Camera): string | null {
    if (!this.root.visible) return null;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(this.root.children, true);
    for (const hit of hits) {
      let object: Object3D | null = hit.object;
      while (object) {
        const id: unknown = object.userData.deviceId;
        if (typeof id === 'string') return id;
        object = object.parent;
      }
    }
    return null;
  }

  // ---------- 内部 ----------

  private addVisual(device: TfDevice): void {
    this.devices.set(device.id, device);
    const color = new Color(deviceTypeColor(device.type));
    const group = new Group();
    group.name = `device:${device.id}`;
    group.position.set(device.three.x, device.three.y, device.three.z);
    group.userData.deviceId = device.id;

    const pip = new Mesh(
      PIP_GEOMETRY,
      // 点位在 11 楼体块内部：关闭深度测试，避免被楼层实体遮挡
      new MeshBasicMaterial({
        color,
        toneMapped: false,
        depthTest: false,
        depthWrite: false,
      }),
    );
    pip.position.set(0, 1.5, 0);
    pip.userData.deviceId = device.id;
    pip.renderOrder = 20;

    const ring = new Mesh(
      RING_GEOMETRY,
      new MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.6,
        depthTest: false,
        depthWrite: false,
        blending: AdditiveBlending,
        toneMapped: false,
      }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.userData.deviceId = device.id;
    ring.renderOrder = 21;

    // 不渲染但参与射线拾取的透明球：手点状态灯几乎点不中，给一个更大的抓取范围
    const hit = new Mesh(
      HIT_GEOMETRY,
      new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, toneMapped: false }),
    );
    hit.position.y = 1;
    hit.userData.deviceId = device.id;

    group.add(pip, ring, hit);
    this.root.add(group);
    this.groups.set(device.id, group);
    this.pips.set(device.id, pip);
    this.rings.set(device.id, ring);

    // 模型还没加载完就先留点位，加载好了再挂模型
    if (this.scenes.has(device.type)) {
      void this.attachModel(device, false);
    }
  }

  private async ensureScene(type: string): Promise<Object3D | null> {
    const cached = this.scenes.get(type);
    if (cached) return cached;
    if (!this.baseUrl || this.loading.has(type)) return null;

    const file = MODEL_FILE[type as TfDevice['type']];
    if (!file) return null;

    this.loading.add(type);
    try {
      const gltf = await new GLTFLoader().loadAsync(`${this.baseUrl}models/devices/${file}`);
      this.scenes.set(type, gltf.scene);
      return gltf.scene;
    } catch (error) {
      console.warn(`[devices] ${file} 加载失败，仅保留点位标记`, error);
      return null;
    } finally {
      this.loading.delete(type);
    }
  }

  private async attachModel(device: TfDevice, waitForLoad = true): Promise<void> {
    let scene = this.scenes.get(device.type);
    if (!scene && waitForLoad) scene = (await this.ensureScene(device.type)) ?? undefined;
    if (!scene) return;

    const group = this.groups.get(device.id);
    // 设备可能在加载期间被删掉，或者模型已经挂过
    if (!group || group.getObjectByName('deviceModel')) return;

    const model = scene.clone(true);
    model.name = 'deviceModel';
    model.scale.setScalar(MODEL_SCALE);
    model.traverse((object) => {
      object.userData.deviceId = device.id;
      const mesh = object as Mesh;
      if (mesh.isMesh) mesh.renderOrder = 19;
    });
    // 让模型底面落在楼层基准上，而不是中心点悬空
    const box = new Box3().setFromObject(model);
    model.position.y = -box.min.y;
    group.add(model);

    const pip = this.pips.get(device.id);
    if (pip) pip.position.y = box.max.y + 0.4;
  }

  private seed(id: string): number {
    let hash = 0;
    for (const char of id) {
      hash = (hash * 31 + char.charCodeAt(0)) % 997;
    }
    return hash / 997;
  }
}
