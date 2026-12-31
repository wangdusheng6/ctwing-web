import { SITES } from '../app/sites';
import type { TfDevice } from '../domains/iot/types';

/**
 * 城堡自有设备。
 *
 * 这 5 台设备会登记进 DeviceStore（site = castle），和塔楼设备走同一条路：
 * 「本站设备」面板的数量、清单、拖拽、增删 / 同步 CTWing 全部认这一份清单，
 * 不会再出现场上 5 个点位、面板却写 0 台的情况。
 *
 * 点位直接给在模型现成的两个房间里（主楼大厅 3 台、娃娃屋客厅 2 台），
 * 坐标由 sites.ts 的房间中心算出来，模型一改这里跟着走。
 *
 * 与通服大厦 11F 设备共用同一个 DevicePowerStore：侧栏开关后，
 * 城堡上的三维点位状态灯同步变化。
 */

type CastleRoom = 'hall' | 'studio';

/** 每台设备落在哪间屋子：大厅 / 娃娃屋客厅 */
const ROOM_OF: Record<string, CastleRoom> = {
  castle_gateway: 'hall',
  castle_light_courtyard: 'studio',
  castle_light_keep: 'hall',
  castle_meter: 'hall',
  castle_sensor: 'studio',
};

interface Spec {
  id: string;
  name: string;
  type: TfDevice['type'];
  floor: string;
}

const SPECS: readonly Spec[] = [
  { id: 'castle_gateway', name: '主楼网关', type: 'gateway', floor: '主楼' },
  { id: 'castle_light_courtyard', name: '庭院照明', type: 'light', floor: '客厅' },
  { id: 'castle_light_keep', name: '塔楼照明', type: 'light', floor: '主楼' },
  { id: 'castle_meter', name: '城堡配电电表', type: 'meter', floor: '主楼' },
  { id: 'castle_sensor', name: '环境温湿度', type: 'temperature_humidity', floor: '客厅' },
];

/** 大厅里的落点（相对大厅中心，避开了娃娃屋占地 9 × 7.84 m） */
const HALL_SLOTS: readonly [number, number][] = [
  [6.0, -6.2],
  [-5.5, 7.3],
  [6.0, 6.8],
];

/** 客厅里的落点（相对娃娃屋中心，留出家具的位置） */
const STUDIO_SLOTS: readonly [number, number][] = [
  [-1.6, 1.2],
  [1.5, -1.3],
];

function buildDevices(): TfDevice[] {
  const rooms = SITES.castle.deviceFloor?.rooms ?? [];
  const hall = rooms.find((room) => room.label.includes('大厅'));
  const studio = rooms.find((room) => room.label.includes('娃娃屋'));

  let hallIndex = 0;
  let studioIndex = 0;

  return SPECS.map((spec) => {
    const room = ROOM_OF[spec.id] ?? 'hall';
    const anchor = room === 'studio' ? studio : hall;
    const slots = room === 'studio' ? STUDIO_SLOTS : HALL_SLOTS;
    const index = room === 'studio' ? studioIndex++ : hallIndex++;
    const offset = slots[index % slots.length];
    const x = (anchor?.center[0] ?? 0) + offset[0];
    const z = (anchor?.center[1] ?? 0) + offset[1];
    // 点位抬 0.35 m：不埋进楼板，也不漂在半空
    const y = (anchor?.floor ?? 0) + 0.35;

    return {
      id: spec.id,
      name: spec.name,
      type: spec.type,
      floor: spec.floor,
      site: 'castle',
      productKey: '',
      deviceName: spec.id,
      three: { x, y, z },
      blender: { x, y: -z, z: y },
    };
  });
}

export const CASTLE_DEVICES: readonly TfDevice[] = buildDevices();
