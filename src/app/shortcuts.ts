/**
 * 快捷键与手势。
 *
 * 键盘：1–5 直达站点、[ / ] 前后站、V 主/次视角、W 全网总览、M 底图、R 复位、? 键位帮助、Esc 退出。
 * 手势：两指捏合缩放、双指拖动平移（镜头跟手指走）、Shift+滚轮绕站点转、Alt+滚轮调俯仰、双击画布复位、触屏三指横滑切站。
 *
 * 滚轮缩放已从 Cesium 手里拿掉（见 bootstrap 里关掉 enableZoom），
 * 触控板「两指滑动」不再被当成缩放，只有「捏合」（浏览器会给带 ctrlKey 的 wheel）才缩放。
 */

/** 每个滚轮档位对应的旋转角度（度） */
const WHEEL_ROTATE_DEG = 12;
/** 每个滚轮档位的俯仰角度（度） */
const WHEEL_PITCH_DEG = 4;
/** 捏合一次滚轮对应的缩放倍率 */
const PINCH_ZOOM_FACTOR = 1.15;
/** 触屏捏合单帧最大倍率 */
const PINCH_MAX_STEP = 1.18;
/** 三指横滑切换站点所需的最小位移（px） */
const SWIPE_THRESHOLD = 70;

export interface ShortcutHandlers {
  /** 按站点注册表下标直达（对应数字键 1–9） */
  goSiteIndex: (index: number) => void;
  /** 沿链路上一站 / 下一站 */
  stepSite: (delta: 1 | -1) => void;
  /** 主视角 ↔ 第二视角（无第二视角时回到主视角） */
  toggleSecondary: () => void;
  /** 站点视角 ↔ 全网总览 */
  toggleWorld: () => void;
  /** 卫星 / 街道底图互换 */
  toggleBase: () => void;
  /** 回到当前站点主视角 */
  resetView: () => void;
  /** Esc：先关设备详情之类的浮层 */
  escape: () => void;
  /** 绕站点旋转（度） */
  orbit: (deltaHeadingDeg: number, deltaPitchDeg: number) => void;
  /** 推拉相机：factor > 1 拉近 */
  zoom: (factor: number) => void;
  /** 按屏幕像素平移视域 */
  pan: (deltaX: number, deltaY: number) => void;
  /** 键位帮助面板开合 */
  toggleHelp: () => void;
}

/** 把值夹到区间里 */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 两个触点的间距，用来算捏合倍率 */
function touchSpread(touches: TouchList): number {
  const a = touches[0];
  const b = touches[1];
  if (!a || !b) return 0;
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

/** 两个触点的中心，用来算双指拖动的位移 */
function touchCenter(touches: TouchList): { x: number; y: number } {
  const a = touches[0];
  const b = touches[1];
  if (!a || !b) return { x: 0, y: 0 };
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}

/** 输入框里打字时不要抢键 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return /^(input|textarea|select)$/i.test(target.tagName);
}

export class Shortcuts {
  private readonly canvas: HTMLCanvasElement;
  private readonly handlers: ShortcutHandlers;
  private touchStartX = 0;
  private swipeFired = false;
  private pinchDistance = 0;
  private dragCenterX = 0;
  private dragCenterY = 0;

  constructor(canvas: HTMLCanvasElement, handlers: ShortcutHandlers) {
    this.canvas = canvas;
    this.handlers = handlers;

    window.addEventListener('keydown', this.onKeyDown);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
    this.canvas.addEventListener('touchstart', this.onTouchStart, { passive: true });
    this.canvas.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.canvas.addEventListener('touchend', this.onTouchEnd, { passive: true });
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.canvas.removeEventListener('touchstart', this.onTouchStart);
    this.canvas.removeEventListener('touchmove', this.onTouchMove);
    this.canvas.removeEventListener('touchend', this.onTouchEnd);
  }

  // ---------- 键盘 ----------

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target)) return;

    const digit = Number.parseInt(event.key, 10);
    if (!Number.isNaN(digit) && digit >= 1 && digit <= 9) {
      event.preventDefault();
      this.handlers.goSiteIndex(digit - 1);
      return;
    }

    switch (event.key) {
      case '[':
        event.preventDefault();
        this.handlers.stepSite(-1);
        break;
      case ']':
        event.preventDefault();
        this.handlers.stepSite(1);
        break;
      case 'v':
      case 'V':
        event.preventDefault();
        this.handlers.toggleSecondary();
        break;
      case 'w':
      case 'W':
        event.preventDefault();
        this.handlers.toggleWorld();
        break;
      case 'm':
      case 'M':
        event.preventDefault();
        this.handlers.toggleBase();
        break;
      case 'r':
      case 'R':
        event.preventDefault();
        this.handlers.resetView();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        this.handlers.orbit(-WHEEL_ROTATE_DEG, 0);
        break;
      case 'ArrowRight':
        event.preventDefault();
        this.handlers.orbit(WHEEL_ROTATE_DEG, 0);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.handlers.orbit(0, WHEEL_PITCH_DEG);
        break;
      case 'ArrowDown':
        event.preventDefault();
        this.handlers.orbit(0, -WHEEL_PITCH_DEG);
        break;
      case '?':
      case '/':
        event.preventDefault();
        this.handlers.toggleHelp();
        break;
      case 'Escape':
        this.handlers.escape();
        break;
      default:
        break;
    }
  };

  // ---------- 滚轮 ----------

  /**
   * 滚轮的四条去路，全部由这里接管（Cesium 的滚轮缩放已在 bootstrap 里关掉）：
   * ctrlKey = 触控板捏合 → 缩放；Shift → 绕行；Alt → 俯仰；其余（双指滑动 / 鼠标滚轮）→ 平移。
   */
  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    event.stopPropagation();

    const direction = event.deltaY > 0 ? 1 : -1;

    if (event.ctrlKey) {
      // 捏合 / Ctrl+滚轮：deltaY < 0 是张开手指（放大），> 0 是捏拢（缩小）
      this.handlers.zoom(direction > 0 ? 1 / PINCH_ZOOM_FACTOR : PINCH_ZOOM_FACTOR);
      return;
    }
    if (event.shiftKey) {
      this.handlers.orbit(direction * WHEEL_ROTATE_DEG, 0);
      return;
    }
    if (event.altKey) {
      this.handlers.orbit(0, -direction * WHEEL_PITCH_DEG);
      return;
    }

    // 双指滑动：按像素滚，deltaMode 为「行」时换算成像素
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    this.handlers.pan(event.deltaX * scale, event.deltaY * scale);
  };

  // ---------- 双击 ----------

  private readonly onDoubleClick = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    this.handlers.resetView();
  };

  // ---------- 触屏：两指捏合缩放、三指横滑切站 ----------

  private readonly onTouchStart = (event: TouchEvent): void => {
    if (event.touches.length === 3) {
      this.touchStartX = event.touches[0]!.clientX;
      this.swipeFired = false;
      this.pinchDistance = 0;
      return;
    }
    if (event.touches.length === 2) {
      this.pinchDistance = touchSpread(event.touches);
      const center = touchCenter(event.touches);
      this.dragCenterX = center.x;
      this.dragCenterY = center.y;
    }
  };

  private readonly onTouchMove = (event: TouchEvent): void => {
    if (event.touches.length === 3) {
      if (this.swipeFired) return;
      const deltaX = event.touches[0]!.clientX - this.touchStartX;
      if (Math.abs(deltaX) < SWIPE_THRESHOLD) return;

      this.swipeFired = true;
      event.preventDefault();
      // 三指左滑看下一站，右滑回上一站
      this.handlers.stepSite(deltaX < 0 ? 1 : -1);
      return;
    }

    if (event.touches.length !== 2) return;

    // 双指手势全部自己接管：拖动平移 + 捏合缩放，浏览器和 Cesium 都不再插手
    event.preventDefault();

    // 拖动：两指中心往哪边走，镜头就往哪边走，画面朝相反方向挪
    const center = touchCenter(event.touches);
    const deltaX = center.x - this.dragCenterX;
    const deltaY = center.y - this.dragCenterY;
    this.dragCenterX = center.x;
    this.dragCenterY = center.y;
    if (deltaX || deltaY) this.handlers.pan(deltaX, deltaY);

    if (this.pinchDistance <= 0) return;
    const spread = touchSpread(event.touches);
    if (spread <= 0) return;
    // 单帧倍率夹在 ±18% 内：手指抖一下不会把相机甩飞
    const ratio = clamp(spread / this.pinchDistance, 1 / PINCH_MAX_STEP, PINCH_MAX_STEP);
    if (ratio > 1.015 || ratio < 0.985) {
      // 手指张开（ratio > 1）应当拉近，捏拢则推远
      this.handlers.zoom(ratio);
    }
    this.pinchDistance = spread;
  };

  private readonly onTouchEnd = (): void => {
    this.swipeFired = false;
    this.pinchDistance = 0;
  };
}
