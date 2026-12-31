import {
  CameraEventType,
  Color, // Cesium 内置颜色工具；用于设置透明背景等颜色。
  Viewer, // Cesium 主视图类；负责创建画布、场景、相机和地球等对象。
  type Scene, // Cesium 场景类型；只导入类型，不会被打包成运行时代码。
} from 'cesium';

// createCesiumRuntime 接受的参数结构。
export interface CesiumRuntimeOptions {
  // Cesium Viewer 要挂载到的 HTML 容器元素。
  container: HTMLElement;
}

// createCesiumRuntime 向调用方暴露的运行时对象结构。
export interface CesiumRuntime {
  // Cesium 的主视图实例，可用于相机、影像和控制操作。
  viewer: Viewer;
  // Cesium 场景实例，包含地球、相机、三维对象和渲染状态。
  scene: Scene;
  /** Cesium 实际渲染的画布（供融合层与 Three 共享） */
  canvas: HTMLCanvasElement;
  // 销毁 Cesium Viewer 并释放相关资源。
  destroy(): void;
}

/**
 * 创建 Cesium 运行时：关闭所有控件与默认渲染循环，
 * 渲染节奏交给融合层统一驱动。
 */
export function createCesiumRuntime(options: CesiumRuntimeOptions): CesiumRuntime {
  // 在指定容器中创建 Viewer，并在构造选项中关闭默认界面和自动渲染。
  const viewer = new Viewer(options.container, {
    // 隐藏底图选择器。
    baseLayerPicker: false,
    // 隐藏地理位置搜索框。
    geocoder: false,
    // 隐藏回到初始视角的 Home 按钮。
    homeButton: false,
    // 隐藏二维/三维/哥伦布视图切换控件。
    sceneModePicker: false,
    // 隐藏导航帮助按钮。
    navigationHelpButton: false,
    // 隐藏顶部动画播放控件。
    animation: false,
    // 隐藏底部时间轴控件。
    timeline: false,
    // 隐藏全屏切换按钮。
    fullscreenButton: false,
    // 隐藏选中实体后显示的信息框。
    infoBox: false,
    // 隐藏实体选中时的选择指示器。
    selectionIndicator: false,
    // 关闭 Cesium 自带的自动渲染循环，由融合层统一控制渲染时机。
    useDefaultRenderLoop: false,
    // 某一帧渲染失败时不要弹"渲染已停止"面板：融合层的渲染循环会自己吞掉异常并继续排帧。
    showRenderLoopErrors: false,
    // 不创建 Cesium 的默认 ion 影像层：本项目不用 ion（没有令牌），
    // 否则 Cesium 每帧都会在画面上叠一条 "default access token" 警告，且必然请求失败。
    // 影像层全部自己管，见 src/app/world-imagery.ts。
    baseLayer: false,
  });

  // 获取 Viewer 内部的场景对象，方便后续配置和返回给调用方。
  const scene = viewer.scene;

  const controller = scene.screenSpaceCameraController;

  controller.enableInputs = true;
  controller.enableZoom = true;
  controller.enableRotate = true;
  controller.enableTranslate = true;
  controller.enableTilt = true;
  controller.enableLook = true;

  // 显式启用：滚轮缩放 + 双指捏合缩放
  controller.zoomEventTypes = [
    CameraEventType.WHEEL,
    CameraEventType.PINCH,
  ];
  // 双指拖动交给 Shortcuts 自己平移（镜头跟手指走），Cesium 的双指俯仰必须摘掉：
  // 它的 PINCH 事件只带「两指平均高度」和「两指夹角」，两指一动就同时触发俯仰环绕，
  // 画面会跟着乱转。桌面端的中键拖动俯仰照旧保留。
  controller.tiltEventTypes = [CameraEventType.MIDDLE_DRAG];
  const handleWheel = (event: WheelEvent) => {
    // 触控板捏合通常带 ctrlKey，阻止浏览器缩放页面
    if (event.ctrlKey) {
      event.preventDefault();
    }
    // 不 stopPropagation，Cesium 仍会收到 wheel 并缩放相机
  };

  options.container.addEventListener('wheel', handleWheel, {
    passive: false,
    capture: true,
  });
  // 城堡尺度很小，允许相机贴近；按你的场景再微调
  controller.minimumZoomDistance = 0.5;
  controller.maximumZoomDistance = 20_000_000;

  // 移动端缩放惯性，别太滑
  controller.inertiaZoom = 0.4;

  // 关闭地球光照变化，避免灯光随时间自动改变场景明暗。
  scene.globe.enableLighting = false;
  // 关闭地形深度检测，避免地形遮挡规则影响当前渲染需求。
  scene.globe.depthTestAgainstTerrain = false;
  // 影像缺失时的底色：默认是刺眼的纯蓝，换成接近地表的中性色，
  // 这样瓦片还没到的头几秒也不会闪出一块黑屏。
  scene.globe.baseColor = Color.fromCssColorString('#4a5349');
  // 将 Cesium 场景背景设为透明，以便与 Three.js 等融合渲染层混合。
  scene.backgroundColor = Color.TRANSPARENT;

  const preventGesture = (event: Event) => {
    event.preventDefault();
  };
  options.container.addEventListener('gesturestart', preventGesture, { passive: false });
  options.container.addEventListener('gesturechange', preventGesture, { passive: false });

  // 将 Viewer、Scene、画布和销毁方法组合成统一运行时接口。
  return {
    // 暴露 Cesium 主视图实例。
    viewer,
    // 暴露 Cesium 场景实例。
    scene,
    // 暴露 Cesium 实际用于渲染的 canvas，供 Three.js 等共享上下文使用。
    canvas: scene.canvas,
    // 定义运行时销毁函数：销毁 Viewer、监听器及 Cesium 相关资源。
    destroy() {
      options.container.removeEventListener('gesturestart', preventGesture);
      options.container.removeEventListener('gesturechange', preventGesture);
      options.container.removeEventListener('wheel', handleWheel, true);
      viewer.destroy();
    },
  };
}
