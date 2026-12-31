import { DEVICE_TYPE_OPTIONS } from '../domains/iot/device-types';
import { byId } from '../shared/dom';

/**
 * 设备增删用到的三个浮层：新增表单、二次确认、轻提示。
 *
 * 只在通服大厦站点用得到，但独立成模块，控制器里就不用再拼 DOM。
 */

export interface DeviceFormResult {
  name: string;
  type: string;
  deviceSn: string;
}

export interface DeviceFormOptions {
  /** 落点（Three 局部坐标，米） */
  point: { x: number; y: number; z: number };
  /** 桥接服务 + 平台凭据是否齐备；缺一个都只能先放本地 */
  platformConfigured: boolean;
  onSubmit: (values: DeviceFormResult) => void | Promise<void>;
}

interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
}

let submitHandler: ((values: DeviceFormResult) => void | Promise<void>) | null = null;
let confirmResolve: ((ok: boolean) => void) | null = null;
let toastTimer = 0;
let bound = false;

/** 新增设备表单；打开前请先让用户点好落点 */
export function openDeviceForm(options: DeviceFormOptions): void {
  const dialog = byId<HTMLDivElement>('deviceDialog');
  const form = byId<HTMLFormElement>('deviceForm');
  const nameInput = byId<HTMLInputElement>('deviceFormName');
  const typeSelect = byId<HTMLSelectElement>('deviceFormType');
  const snInput = byId<HTMLInputElement>('deviceFormSn');
  const hint = byId<HTMLElement>('deviceFormHint');
  if (!dialog || !form || !nameInput || !typeSelect || !snInput) return;

  bindDialogEvents();

  typeSelect.replaceChildren(
    ...DEVICE_TYPE_OPTIONS.map((option) => {
      const el = document.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      return el;
    }),
  );

  const stamp = Date.now().toString(36).slice(-4).toUpperCase();
  nameInput.value = '';
  nameInput.placeholder = '例如：11F 东区温湿度';
  typeSelect.value = 'temperature_humidity';
  snInput.value = `WL-${stamp}`;

  if (hint) {
    const { x, y, z } = options.point;
    const coords = `落点 x ${x.toFixed(1)} · y ${y.toFixed(1)} · z ${z.toFixed(1)}（米）`;
    hint.textContent = options.platformConfigured
      ? `${coords} · 提交后自动创建到 CTWing`
      : `${coords} · 未配 CTWing 凭据，先只存本地`;
  }

  submitHandler = options.onSubmit;
  dialog.hidden = false;
  window.setTimeout(() => nameInput.focus(), 30);
}

/** 二次确认，返回是否点了确认 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  const dialog = byId<HTMLDivElement>('confirmDialog');
  const title = byId<HTMLElement>('confirmTitle');
  const message = byId<HTMLElement>('confirmMessage');
  const ok = byId<HTMLButtonElement>('confirmOk');
  if (!dialog || !title || !message || !ok) return Promise.resolve(window.confirm(options.message));

  bindDialogEvents();
  title.textContent = options.title;
  message.textContent = options.message;
  ok.textContent = options.confirmText ?? '确认';
  ok.classList.toggle('is-danger', Boolean(options.danger));
  dialog.hidden = false;
  window.setTimeout(() => ok.focus(), 30);

  return new Promise<boolean>((resolve) => {
    confirmResolve = resolve;
  });
}

/** 轻提示：右下角一条，2.6 秒后自己消失 */
export function toast(message: string, kind: 'ok' | 'warn' | 'error' = 'ok'): void {
  const el = byId<HTMLDivElement>('toast');
  if (!el) return;
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  el.classList.remove('is-show');
  // 强制回流，连续两次提示才会重新播放入场动画
  void el.offsetWidth;
  el.classList.add('is-show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove('is-show');
    el.hidden = true;
  }, 2600);
}

function bindDialogEvents(): void {
  if (bound) return;
  bound = true;

  const deviceDialog = byId<HTMLDivElement>('deviceDialog');
  const deviceForm = byId<HTMLFormElement>('deviceForm');
  deviceDialog?.querySelectorAll<HTMLElement>('[data-close]').forEach((el) => {
    el.addEventListener('click', () => {
      if (deviceDialog) deviceDialog.hidden = true;
      submitHandler = null;
    });
  });

  deviceForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const nameInput = byId<HTMLInputElement>('deviceFormName');
    const typeSelect = byId<HTMLSelectElement>('deviceFormType');
    const snInput = byId<HTMLInputElement>('deviceFormSn');
    if (!nameInput || !typeSelect || !snInput) return;

    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      return;
    }
    const handler = submitHandler;
    submitHandler = null;
    if (deviceDialog) deviceDialog.hidden = true;
    void handler?.({
      name,
      type: typeSelect.value,
      deviceSn: snInput.value.trim(),
    });
  });

  const confirmDialog = byId<HTMLDivElement>('confirmDialog');
  const finish = (ok: boolean): void => {
    if (confirmDialog) confirmDialog.hidden = true;
    const resolve = confirmResolve;
    confirmResolve = null;
    resolve?.(ok);
  };
  confirmDialog?.querySelectorAll<HTMLElement>('[data-close]').forEach((el) => {
    el.addEventListener('click', () => finish(false));
  });
  byId('confirmOk')?.addEventListener('click', () => finish(true));

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (deviceDialog && !deviceDialog.hidden) {
      deviceDialog.hidden = true;
      submitHandler = null;
      event.stopPropagation();
    }
    if (confirmDialog && !confirmDialog.hidden) finish(false);
  });
}
