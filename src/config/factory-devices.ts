import { SITES } from '../app/sites';
import type { TfDevice } from '../domains/iot/types';

/**
 * 食品工厂的自有设备（灌装产线 / 公用工程 / 仓储）。
 *
 * 点位不是手写坐标，而是 `scripts/build-factory.py` 里 `DEV_*` 空物体的位置，
 * 导出时同步写到 `scripts/factory-anchors.json`。模型改一次，跑一次脚本，
 * 点位就跟着走到新的机器上，不会出现"点位飘在输送带外边"。
 *
 * 和城堡一样登记进 DeviceStore（site = factory）：「本站设备」计数、清单、
 * 拖拽、增删与 CTWing 同步只认这一份。
 */

interface Spec {
  id: string;
  name: string;
  type: TfDevice['type'];
  floor: string;
  /** Three 局部坐标（米）：与 build-factory.py 的 DEV_* 锚点一致 */
  at: [number, number, number];
}

const SPECS: readonly Spec[] = [
  { id: 'fac_filler', name: '灌装机 FILL-01', type: 'filling', floor: '灌装车间', at: [6, 4.75, 6] },
  { id: 'fac_capper', name: '旋盖机 CAP-01', type: 'capping', floor: '灌装车间', at: [14, 4.05, 6] },
  { id: 'fac_labeler', name: '贴标机 LBL-01', type: 'labeling', floor: '灌装车间', at: [20, 3.85, 6] },
  { id: 'fac_casepacker', name: '装箱机 PKG-01', type: 'packaging', floor: '灌装车间', at: [31, 4.15, 6] },
  { id: 'fac_conveyor', name: '灌装输送线 CVY-01', type: 'conveyor', floor: '灌装车间', at: [0, 1.45, 6] },
  { id: 'fac_cip', name: 'CIP 清洗站 CIP-01', type: 'cip', floor: 'CIP 站', at: [-17, 4.15, 5] },
  { id: 'fac_tankmix_1', name: '调配罐 T-101', type: 'tank', floor: '调配区', at: [-28, 5.85, 8] },
  { id: 'fac_tankmix_2', name: '调配罐 T-102', type: 'tank', floor: '调配区', at: [-28, 5.85, -8] },
  { id: 'fac_feedpump', name: '进料泵 P-101', type: 'pump', floor: '灌装车间', at: [-13.6, 1.05, -3] },
  { id: 'fac_robot', name: '码垛机器人 ROB-01', type: 'robot', floor: '灌装车间', at: [30, 1.85, -10] },
  { id: 'fac_coldroom', name: '冷库制冷机组 CR-01', type: 'chiller', floor: '冷库', at: [46, 5.15, -4] },
  { id: 'fac_boiler', name: '蒸汽锅炉 B-01', type: 'boiler', floor: '动力站', at: [48, 4.15, -32] },
  { id: 'fac_aircomp', name: '空压机 AC-01', type: 'compressor', floor: '动力站', at: [56, 2.85, -32] },
  { id: 'fac_tankfarm', name: '室外储罐 T-201', type: 'tank', floor: '储罐区', at: [-74, 9.95, -4] },
  { id: 'fac_warehouse', name: '成品仓网关 GW-02', type: 'gateway', floor: '成品仓', at: [54, 5.15, 30] },
  { id: 'fac_mainmeter', name: '车间总电表 E-01', type: 'meter', floor: '灌装车间', at: [-38, 1.75, 18] },
  { id: 'fac_gateway', name: '厂区网关 GW-01', type: 'gateway', floor: '灌装车间', at: [-56, 3.55, -20] },

  // ---------- 无菌冷灌装段（QB/T 4213—2023 / QB/T 5522—2020 必选设备） ----------
  { id: 'fac_orienter', name: '理瓶机 ORD-01', type: 'orienter', floor: '灌装车间', at: [-15, 3.6, 10] },
  { id: 'fac_blow', name: '吹瓶机 BLW-01', type: 'blower', floor: '灌装车间', at: [-21, 3.2, 10] },
  { id: 'fac_rinser', name: '冲瓶杀菌机 RIN-01', type: 'rinser', floor: '灌装车间', at: [-4, 4.3, -6] },
  { id: 'fac_caps', name: '理盖杀菌机 CAP-02', type: 'capper', floor: '灌装车间', at: [10, 3.7, 2.6] },
  { id: 'fac_homogenizer', name: '均质机 HMG-01', type: 'homogenizer', floor: '调配区', at: [-24, 3.2, -2.6] },
  { id: 'fac_uht', name: 'UHT 杀菌机 UHT-01', type: 'uht', floor: '调配区', at: [-24.2, 3.5, 2] },
  { id: 'fac_ast', name: '无菌罐 AST-01', type: 'tank', floor: '调配区', at: [-20, 4.9, 11] },
  { id: 'fac_sip', name: 'SIP 灭菌站 SIP-01', type: 'sip', floor: 'CIP 站', at: [-18.5, 2.6, -2.2] },
  { id: 'fac_waste', name: '废液回收站 WWR-01', type: 'waste', floor: 'CIP 站', at: [-32, 2.9, -13] },
  { id: 'fac_ahu', name: '洁净空调 AHU-01', type: 'ahu', floor: '动力站', at: [32, 3.6, 14] },
  { id: 'fac_wfi', name: '无菌水/无菌气 WFI-01', type: 'wfi', floor: '动力站', at: [-30, 3.8, 12.9] },
  { id: 'fac_coder', name: '喷码机 Coder', type: 'coder', floor: '灌装车间', at: [25.2, 2.5, -6] },
  { id: 'fac_detector', name: '液位/称重检测 DET-01', type: 'detector', floor: '灌装车间', at: [17, 2.7, -3.2] },
  { id: 'fac_metal', name: '金属探测机 MD-01', type: 'metal', floor: '灌装车间', at: [21.5, 3, -3.2] },
  { id: 'fac_sleeve', name: '套标热缩机 Sleeve', type: 'sleeve', floor: '灌装车间', at: [23.5, 3.4, -9.6] },
  { id: 'fac_sealer', name: '封箱机 SEAL-01', type: 'sealer', floor: '灌装车间', at: [31, 2.7, -10.5] },
  { id: 'fac_wrapper', name: '缠膜机 WRAP-01', type: 'wrapper', floor: '灌装车间', at: [24, 3.1, -10.5] },
];

function buildDevices(): TfDevice[] {
  const rooms = SITES.factory.deviceFloor?.rooms ?? [];
  return SPECS.map((spec) => {
    const room = rooms.find((item) => item.label === spec.floor);
    const [x, y, z] = spec.at;
    // 房间中心只用于面板上标注"哪一间"，位置本身来自模型锚点
    const placed = room ? [x, Math.max(y, room.floor + 0.35), z] : [x, y, z];
    return {
      id: spec.id,
      name: spec.name,
      type: spec.type,
      floor: spec.floor,
      site: 'factory',
      productKey: '',
      deviceName: spec.id,
      three: { x: placed[0], y: placed[1], z: placed[2] },
      blender: { x: placed[0], y: -placed[2], z: placed[1] },
      source: 'blender' as const,
    };
  });
}

export const FACTORY_DEVICES: readonly TfDevice[] = buildDevices();
