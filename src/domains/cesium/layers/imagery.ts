import {
  ImageryLayer,
  TileMapServiceImageryProvider,
  UrlTemplateImageryProvider,
  buildModuleUrl,
  type ImageryProvider,
  type Viewer,
} from 'cesium';

export type ImageryPreset = 'amap' | 'amap-street' | 'osm' | 'world-satellite' | 'natural-earth';

// 官方 tile.openstreetmap.org 在国内直连不通（实测超时），德国镜像可用：z15–z18 实测 200，
// 内容就是新天鹅堡一带的真实地形（湖泊、森林、步道、建筑名都有），城堡站点靠它兜底。
const OSM_URL = 'https://tile.openstreetmap.de/{z}/{x}/{y}.png';
// 高德卫星影像：国内直连可用、免密钥。{s} 是 1~4 号子域。
// 高德用"左上原点"的 XYZ 编号，对应 Cesium 模板里的 {y}（{reverseY} 是自下而上的 TMS 编号，
// 用它会把请求打到南半球，高德只回一张"此区域暂无卫星图"的灰绿占位图）。
const AMAP_SAT_URL =
  'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}';
// 高德街道图（style=8）：白底矢量路网 + 路名 + POI，卫星图看不到街道时用它。
// 注意它是**不透明白底**，不能叠在卫星上做"路网注记层"，只能整层替换。
const AMAP_STREET_URL =
  'https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}';
// 境外卫星影像：Esri World Imagery，免密钥、全球覆盖（实测城堡一带 z15 瓦片 200）。
// 高德卫星只覆盖国内，境外只会回一张灰绿占位图，所以境外站点的"卫星"用它。
// 注意它的编号顺序是 z/y/x，不是 Cesium 模板默认的 z/x/y。
const WORLD_SAT_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

/** 按预设创建影像服务 */
export async function createImageryProvider(preset: ImageryPreset): Promise<ImageryProvider> {
  switch (preset) {
    case 'amap':
      return new UrlTemplateImageryProvider({
        url: AMAP_SAT_URL,
        subdomains: ['1', '2', '3', '4'],
        maximumLevel: 18,
        credit: '© 高德地图',
      });
    case 'amap-street':
      return new UrlTemplateImageryProvider({
        url: AMAP_STREET_URL,
        subdomains: ['1', '2', '3', '4'],
        maximumLevel: 18,
        credit: '© 高德地图',
      });
    case 'world-satellite':
      return new UrlTemplateImageryProvider({
        url: WORLD_SAT_URL,
        maximumLevel: 18,
        credit: '© Esri, Maxar, Earthstar Geographics',
      });
    case 'osm':
      return new UrlTemplateImageryProvider({
        url: OSM_URL,
        maximumLevel: 19,
        credit: '© OpenStreetMap contributors',
      });
    case 'natural-earth':
      // Cesium 自带的离线底图（随 vite 静态拷贝到 /cesium/Assets），断网时也能显示世界地图
      return TileMapServiceImageryProvider.fromUrl(
        buildModuleUrl('Assets/Textures/NaturalEarthII'),
      );
  }
}

export interface AddLayerOptions {
  alpha?: number;
  brightness?: number;
  show?: boolean;
}

/** 添加影像图层 */
export function addImageryLayer(
  viewer: Viewer,
  provider: ImageryProvider,
  options: AddLayerOptions = {},
): ImageryLayer {
  const layer = viewer.imageryLayers.addImageryProvider(provider);
  if (options.alpha !== undefined) layer.alpha = options.alpha;
  if (options.brightness !== undefined) layer.brightness = options.brightness;
  if (options.show !== undefined) layer.show = options.show;
  return layer;
}

/** 移除并销毁影像图层 */
export function removeImageryLayer(viewer: Viewer, layer: ImageryLayer): void {
  viewer.imageryLayers.remove(layer, true);
}

/** 使用预设影像铺底 */
export async function usePresetImagery(
  viewer: Viewer,
  preset: ImageryPreset,
  options?: AddLayerOptions,
): Promise<ImageryLayer> {
  const provider = await createImageryProvider(preset);
  return addImageryLayer(viewer, provider, options);
}
