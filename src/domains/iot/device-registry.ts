import { tfDistrictConfig } from '../../config/tf-district';
import type { DeviceConfigFile, TfDevice } from './types';

/** 读取由 Blender 导出的设备锚点清单 */
export async function fetchTfDevices(): Promise<TfDevice[]> {
  const url = `${import.meta.env.BASE_URL}${tfDistrictConfig.model.devicesUrl}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`设备清单加载失败（HTTP ${response.status}）：${url}`);
  }
  const data = (await response.json()) as DeviceConfigFile;
  if (!Array.isArray(data.devices)) {
    throw new Error('设备清单格式不正确：缺少 devices 数组');
  }
  return data.devices;
}
