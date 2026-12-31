import { byId, setText } from '../shared/dom';
import {
  SEASON_KEYS,
  compassLabel,
  type SeasonKey,
  type SunSample,
} from '../shared/geo/solar';
import type { SunState } from './sun';

/** 轨迹图的画布尺寸（SVG 用户单位），与 index.html 里的 viewBox 一致 */
const WIDTH = 220;
const HEIGHT = 92;
const PAD_X = 12;
const PAD_TOP = 10;
const PAD_BOTTOM = 8;
/** 纵轴下限：太阳降到这里就是全黑，与太阳控制器保持一致 */
const FLOOR_DEG = -18;

export interface SunPanelHandlers {
  /** 沿轨迹拖动太阳（时角，度） */
  onHourAngle(deg: number): void;
  /** 调太阳高度角（度） */
  onElevation(deg: number): void;
  /** 换一条轨迹（季节） */
  onSeason(season: SeasonKey): void;
  /** 面板正在拖轨迹 / 滑杆：按住时间，松开后继续按真实速度走 */
  onDragging?(active: boolean): void;
}

/** 地方真太阳时（小时）→ "14:41" */
export function formatSolarHours(hours: number): string {
  const minutes = Math.round((((hours % 24) + 24) % 24) * 60);
  const hour = Math.floor(minutes / 60) % 24;
  return `${String(hour).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** 场景时刻 → 站点当地日期（按经度换算成地方平太阳时再取日期） */
function formatSceneDate(utcMs: number, longitudeDeg: number): string {
  const local = new Date(utcMs + longitudeDeg * 240_000);
  const month = String(local.getUTCMonth() + 1).padStart(2, '0');
  const day = String(local.getUTCDate()).padStart(2, '0');
  return `${local.getUTCFullYear()}-${month}-${day}`;
}

/**
 * 太阳面板：一张可以拖着走的太阳轨迹图 + 太阳高度角滑杆 + 方位角 / 距离 / 视直径读数 + 季节切换。
 *
 * 面板只负责显示与收集输入，真正的太阳位置由 SunController 算。
 * 太阳按真实速度自己走，所以面板每 0.25 秒会被刷新一次：拖动期间不回写控件，
 * 免得用户手里的滑杆 / 圆点被时钟推走。
 */
export class SunPanel {
  private readonly svg = document.getElementById('sunArc') as SVGSVGElement | null;
  private readonly pathAbove = document.getElementById('sunArcAbove');
  private readonly pathBelow = document.getElementById('sunArcBelow');
  private readonly horizon = document.getElementById('sunArcHorizon');
  private readonly dot = document.getElementById('sunArcDot');
  private readonly slider = byId<HTMLInputElement>('sunElevation');
  private readonly elevationValue = byId('sunElevationValue');
  private readonly azimuthValue = byId('sunAzimuthValue');
  private readonly distanceValue = byId('sunDistanceValue');
  private readonly diameterValue = byId('sunDiameterValue');
  private readonly dateValue = byId('sunDateValue');
  private readonly clock = byId('sunClock');
  private readonly seasonButtons = new Map<SeasonKey, HTMLButtonElement>();

  private readonly handlers: SunPanelHandlers;
  private state: SunState | null = null;
  private trajectory: readonly SunSample[] = [];
  private dragging = false;
  private sliderActive = false;

  constructor(handlers: SunPanelHandlers) {
    this.handlers = handlers;

    this.svg?.addEventListener('pointerdown', this.handlePointerDown);
    this.svg?.addEventListener('pointermove', this.handlePointerMove);
    this.svg?.addEventListener('pointerup', this.handlePointerUp);
    this.svg?.addEventListener('pointercancel', this.handlePointerUp);
    this.slider?.addEventListener('input', this.handleSlider);
    this.slider?.addEventListener('pointerdown', this.handleSliderDown);
    this.slider?.addEventListener('pointerup', this.handleSliderUp);
    this.slider?.addEventListener('pointercancel', this.handleSliderUp);
    this.slider?.addEventListener('change', this.handleSliderUp);
    this.slider?.addEventListener('blur', this.handleSliderUp);

    const seasons = byId('sunSeasons');
    for (const button of seasons?.querySelectorAll<HTMLButtonElement>('button[data-season]') ?? []) {
      const season = button.dataset.season as SeasonKey | undefined;
      if (!season || !SEASON_KEYS.includes(season)) continue;
      this.seasonButtons.set(season, button);
      button.addEventListener('click', () => this.handlers.onSeason(season));
    }
  }

  dispose(): void {
    this.svg?.removeEventListener('pointerdown', this.handlePointerDown);
    this.svg?.removeEventListener('pointermove', this.handlePointerMove);
    this.svg?.removeEventListener('pointerup', this.handlePointerUp);
    this.svg?.removeEventListener('pointercancel', this.handlePointerUp);
    this.slider?.removeEventListener('input', this.handleSlider);
    this.slider?.removeEventListener('pointerdown', this.handleSliderDown);
    this.slider?.removeEventListener('pointerup', this.handleSliderUp);
    this.slider?.removeEventListener('pointercancel', this.handleSliderUp);
    this.slider?.removeEventListener('change', this.handleSliderUp);
    this.slider?.removeEventListener('blur', this.handleSliderUp);
  }

  /** 太阳位置或轨迹变了就刷新一遍 */
  update(state: SunState, trajectory: readonly SunSample[]): void {
    const rebuilt = this.trajectory !== trajectory;
    this.state = state;
    this.trajectory = trajectory;

    if (rebuilt) this.drawTrajectory();

    if (this.slider) {
      // 轨迹最高点就是滑杆上限：换季节、换纬度后可拖的范围跟着变
      this.slider.max = String(Math.ceil(state.noonElevationDeg));
      // 用户正按着滑杆：不回写，不然会和真实流动的太阳抢
      if (!this.sliderActive) {
        this.slider.value = String(Math.round(state.elevationDeg));
      }
    }
    setText(this.elevationValue, `${Math.round(state.elevationDeg)}°`);
    setText(
      this.azimuthValue,
      `${Math.round(state.azimuthDeg)}° ${compassLabel(state.azimuthDeg)}`,
    );
    setText(this.clock, formatSolarHours(state.solarHours));
    setText(this.distanceValue, `${(state.distanceMeters / 1e11).toFixed(4)} 亿 km`);
    setText(this.diameterValue, `${state.angularDiameterDeg.toFixed(3)}°`);
    setText(this.dateValue, formatSceneDate(state.utcMs, state.longitudeDeg));

    if (this.dot && !this.dragging) {
      // 深夜里时角会超出轨迹两端（轨迹画到"全黑"为止），圆点夹在图内
      const x = Math.min(WIDTH - PAD_X, Math.max(PAD_X, this.xOf(state.hourAngleDeg)));
      this.dot.setAttribute('cx', x.toFixed(1));
      this.dot.setAttribute('cy', this.yOf(state.elevationDeg).toFixed(1));
    }
    for (const [season, button] of this.seasonButtons) {
      button.classList.toggle('is-active', season === state.season);
    }
  }

  // ---------- 内部 ----------

  private xOf(hourAngleDeg: number): number {
    const limit = this.state?.hourAngleLimitDeg ?? 180;
    return PAD_X + ((hourAngleDeg + limit) / (2 * limit)) * (WIDTH - 2 * PAD_X);
  }

  private yOf(elevationDeg: number): number {
    const top = this.state?.noonElevationDeg ?? 60;
    const ratio = (elevationDeg - FLOOR_DEG) / Math.max(1, top - FLOOR_DEG);
    return PAD_TOP + (1 - ratio) * (HEIGHT - PAD_TOP - PAD_BOTTOM);
  }

  /** 画轨迹：地平线以上实线，以下虚线 */
  private drawTrajectory(): void {
    const above: string[] = [];
    const below: string[] = [];
    let previous: 'above' | 'below' | null = null;
    for (const sample of this.trajectory) {
      const kind = sample.elevationDeg >= 0 ? 'above' : 'below';
      const target = kind === 'above' ? above : below;
      const point = `${this.xOf(sample.hourAngleDeg).toFixed(1)},${this.yOf(sample.elevationDeg).toFixed(1)}`;
      target.push(`${previous === kind ? 'L' : 'M'}${point}`);
      previous = kind;
    }
    this.pathAbove?.setAttribute('d', above.join(' '));
    this.pathBelow?.setAttribute('d', below.join(' '));

    if (this.horizon) {
      const y = this.yOf(0).toFixed(1);
      this.horizon.setAttribute('y1', y);
      this.horizon.setAttribute('y2', y);
    }
  }

  private toSvgPoint(event: PointerEvent): { x: number; y: number } | null {
    const svg = this.svg;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: ((event.clientX - rect.left) / rect.width) * WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * HEIGHT,
    };
  }

  /** 把指针吸到轨迹上离它最近的那一点 */
  private dragTo(event: PointerEvent): void {
    const point = this.toSvgPoint(event);
    if (!point || this.trajectory.length === 0) return;

    let best = this.trajectory[0]!;
    let bestCost = Infinity;
    for (const sample of this.trajectory) {
      const dx = this.xOf(sample.hourAngleDeg) - point.x;
      const dy = this.yOf(sample.elevationDeg) - point.y;
      const cost = dx * dx + dy * dy;
      if (cost < bestCost) {
        bestCost = cost;
        best = sample;
      }
    }
    this.handlers.onHourAngle(best.hourAngleDeg);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.dragging = true;
    this.handlers.onDragging?.(true);
    this.svg?.setPointerCapture(event.pointerId);
    this.dragTo(event);
    event.preventDefault();
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragTo(event);
    event.preventDefault();
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragging = false;
    this.handlers.onDragging?.(false);
    if (this.svg?.hasPointerCapture(event.pointerId)) {
      this.svg.releasePointerCapture(event.pointerId);
    }
  };

  private readonly handleSlider = (): void => {
    if (!this.slider) return;
    this.handlers.onElevation(Number(this.slider.value));
  };

  private readonly handleSliderDown = (): void => {
    this.sliderActive = true;
    this.handlers.onDragging?.(true);
  };

  private readonly handleSliderUp = (): void => {
    if (!this.sliderActive) return;
    this.sliderActive = false;
    this.handlers.onDragging?.(false);
  };
}
