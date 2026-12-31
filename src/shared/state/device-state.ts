import type { RuntimeState } from '../types/state';

const DEFAULT_STATE: RuntimeState = {
  ready: false,
  fusionReady: false,
  device: 'unknown',
  fps: 0,
};

type Listener = (state: RuntimeState) => void;

class DeviceStateStore {
  private state: RuntimeState = { ...DEFAULT_STATE };
  private readonly listeners = new Set<Listener>();

  get(): RuntimeState {
    return this.state;
  }

  patch(patch: Partial<RuntimeState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** 全局唯一的运行态仓库 */
export const deviceState = new DeviceStateStore();
