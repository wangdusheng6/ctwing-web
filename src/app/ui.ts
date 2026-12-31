import { byId, setText } from '../shared/dom';
import { measuredFloorHeight } from './site-device-controller';
import type { SiteDefinition, SiteKey } from './sites';

/** 工具栏视角按钮：站点主视角 / 第二视角 / 第三视角 / 设备层 / 全网总览 */
export type ViewKind = 'primary' | 'secondary' | 'tertiary' | 'device' | 'world';

/** 底图类型：高德卫星照 / 高德街道图 */
export type BaseKind = 'satellite' | 'street';

/** 侧栏链路里的一行：一条链路就是全部站点按顺序排开 */
export interface ChainRow {
  key: SiteKey;
  label: string;
  /** 与上一站的地表距离，第一行为 null */
  edgeBefore: string | null;
}

export interface UiHandlers {
  onSelectSite: (key: SiteKey) => void;
  onSelectView: (kind: ViewKind) => void;
  onSelectBase: (kind: BaseKind) => void;
}

/**
 * 页面外壳：所有 DOM 读写集中在这里，bootstrap 只负责场景逻辑。
 * 站点标签与链路都按注册表动态生成，新增站点不用再改 HTML。
 */
export class UiShell {
  private readonly app = byId('app');
  private readonly tabsNav = byId('siteTabs');
  private readonly chainList = byId<HTMLOListElement>('linkChain');
  private readonly toolbarTitle = byId('toolbarTitle');
  private readonly btnPrimary = byId<HTMLButtonElement>('btnViewPrimary');
  private readonly btnSecondary = byId<HTMLButtonElement>('btnViewSecondary');
  private readonly btnTertiary = byId<HTMLButtonElement>('btnViewTertiary');
  private readonly btnDevice = byId<HTMLButtonElement>('btnViewDevice');
  private readonly btnWorld = byId<HTMLButtonElement>('btnViewWorld');
  private readonly btnBaseSat = byId<HTMLButtonElement>('btnBaseSat');
  private readonly btnBaseStreet = byId<HTMLButtonElement>('btnBaseStreet');
  private readonly hud = byId('hud');
  private readonly status = byId('status');
  private readonly tfStatus = byId('tfStatus');
  private readonly loading = byId('loading');
  private readonly keyHelp = byId('keyHelp');
  private readonly keyHelpClose = byId<HTMLButtonElement>('keyHelpClose');
  private readonly sceneName = byId('sceneName');
  private readonly scenePlace = byId('scenePlace');
  private readonly sceneCoord = byId('sceneCoord');
  private readonly btnSidebar = byId<HTMLButtonElement>('btnSidebar');
  private readonly backdrop = byId('sidebarBackdrop');
  private readonly narrowQuery = window.matchMedia('(max-width: 860px)');

  private readonly handlers: UiHandlers;
  private readonly tabs = new Map<SiteKey, HTMLButtonElement>();
  private readonly chainRows = new Map<SiteKey, HTMLLIElement>();

  constructor(sites: readonly SiteDefinition[], chain: readonly ChainRow[], handlers: UiHandlers) {
    this.handlers = handlers;
    this.buildTabs(sites);
    this.buildChain(chain);
    this.btnPrimary?.addEventListener('click', this.onPrimary);
    this.btnSecondary?.addEventListener('click', this.onSecondary);
    this.btnTertiary?.addEventListener('click', this.onTertiary);
    this.btnWorld?.addEventListener('click', this.onWorld);
    this.btnDevice?.addEventListener('click', this.onDevice);
    this.btnBaseSat?.addEventListener('click', this.onBaseSat);
    this.btnBaseStreet?.addEventListener('click', this.onBaseStreet);
    this.keyHelpClose?.addEventListener('click', this.closeKeyHelp);
    this.btnSidebar?.addEventListener('click', this.toggleSidebar);
    this.backdrop?.addEventListener('click', this.closeSidebar);
    this.narrowQuery.addEventListener('change', this.onNarrowChange);
    this.syncToggle();
  }

  /** 切换到某个站点时刷新标题、标签、链路高亮 */
  applySite(site: SiteDefinition): void {
    if (this.app) this.app.dataset.site = site.key;
    for (const [key, button] of this.tabs) {
      button.classList.toggle('is-active', key === site.key);
    }
    for (const [key, row] of this.chainRows) {
      row.classList.toggle('is-active', key === site.key);
      const button = row.querySelector('button');
      if (button) button.setAttribute('aria-current', key === site.key ? 'true' : 'false');
    }
    setText(this.toolbarTitle, site.title);
    document.title = site.windowTitle;

    // 场景信息：所有站点同一套字段，只有值不同
    setText(this.sceneName, site.mapLabel);
    setText(this.scenePlace, site.place ?? site.mapLabel);
    setText(
      this.sceneCoord,
      `${site.wgs84.longitude.toFixed(5)}, ${site.wgs84.latitude.toFixed(5)}`,
    );

    // 只有提供第二取景的站点才显示"11 楼"之类的按钮
    const secondary = site.views.secondary;
    if (this.btnSecondary) {
      this.btnSecondary.hidden = !secondary;
      if (secondary) this.btnSecondary.textContent = secondary.label;
    }
    // 第三取景（城堡的客厅内景）同理
    const tertiary = site.views.tertiary;
    if (this.btnTertiary) {
      this.btnTertiary.hidden = !tertiary;
      if (tertiary) this.btnTertiary.textContent = tertiary.label;
    }
    if (this.btnPrimary) this.btnPrimary.textContent = site.views.primary.label;

    // 设备层按钮：只有「需要另铺楼板」的塔楼才有；城堡设备就在现成房间里，走娃娃屋全景 / 客厅
    if (this.btnDevice) {
      const floor = site.deviceFloor;
      this.btnDevice.hidden = !floor || Boolean(floor.rooms?.length);
      if (floor) this.btnDevice.textContent = '设备层';
    }

    // 场景信息里的设备位置与楼层标高
    setText(byId('siteDeviceFloorName'), site.deviceSpot ?? site.deviceFloor?.label ?? '—');
    const rooms = site.deviceFloor?.rooms;
    // 城堡那 5 台设备已经并进「本站设备」清单：上面的「本地设备」块不再重复列一遍
    const localSection = document.querySelector<HTMLElement>('.sidebar__section--local');
    if (localSection) localSection.hidden = Boolean(rooms?.length);
    const deviceHeight =
      measuredFloorHeight(site.key) ?? site.deviceLevel ?? site.deviceFloor?.height ?? null;
    setText(byId('siteDeviceFloorHeight'), deviceHeight === null ? '—' : `${deviceHeight.toFixed(0)} m`);
  }

  /** 高亮当前视角按钮 */
  setActiveView(kind: ViewKind): void {
    this.btnPrimary?.classList.toggle('is-active', kind === 'primary');
    this.btnSecondary?.classList.toggle('is-active', kind === 'secondary');
    this.btnTertiary?.classList.toggle('is-active', kind === 'tertiary');
    this.btnDevice?.classList.toggle('is-active', kind === 'device');
    this.btnWorld?.classList.toggle('is-active', kind === 'world');
  }

  /** 高亮当前底图按钮 */
  setActiveBase(kind: BaseKind): void {
    this.btnBaseSat?.classList.toggle('is-active', kind === 'satellite');
    this.btnBaseStreet?.classList.toggle('is-active', kind === 'street');
  }

  setHud(text: string): void {
    setText(this.hud, text);
  }

  setStatus(text: string): void {
    setText(this.status, text);
  }

  setTfStatus(text: string): void {
    setText(this.tfStatus, text);
  }

  get keyHelpOpen(): boolean {
    return Boolean(this.keyHelp && !this.keyHelp.hidden);
  }

  toggleKeyHelp(): void {
    if (!this.keyHelp) return;
    this.keyHelp.hidden = !this.keyHelp.hidden;
  }

  closeKeyHelp = (): void => {
    if (this.keyHelp) this.keyHelp.hidden = true;
  };

  get isSidebarOpen(): boolean {
    return Boolean(this.app?.classList.contains('sidebar-open'));
  }

  toggleSidebar = (): void => {
    if (!this.app) return;
    if (this.narrowQuery.matches) {
      this.app.classList.toggle('sidebar-open');
    } else {
      this.app.classList.toggle('sidebar-collapsed');
    }
    this.syncToggle();
  };

  closeSidebar = (): void => {
    this.app?.classList.remove('sidebar-open');
    this.syncToggle();
  };

  private syncToggle(): void {
    if (!this.app || !this.btnSidebar) return;
    const open = this.narrowQuery.matches
      ? this.app.classList.contains('sidebar-open')
      : !this.app.classList.contains('sidebar-collapsed');
    this.btnSidebar.setAttribute('aria-expanded', String(open));
  }

  private onNarrowChange = (): void => {
    if (!this.app) return;
    // 跨断点时清掉另一种布局留下的状态类，避免宽屏残留抽屉态
    if (this.narrowQuery.matches) this.app.classList.remove('sidebar-collapsed');
    else this.app.classList.remove('sidebar-open');
    this.syncToggle();
  };

  hideLoading(): void {
    if (this.loading) this.loading.hidden = true;
  }

  showError(text: string): void {
    if (!this.loading) return;
    this.loading.hidden = false;
    this.loading.textContent = text;
  }

  dispose(): void {
    this.btnPrimary?.removeEventListener('click', this.onPrimary);
    this.btnSecondary?.removeEventListener('click', this.onSecondary);
    this.btnTertiary?.removeEventListener('click', this.onTertiary);
    this.btnDevice?.removeEventListener('click', this.onDevice);
    this.btnWorld?.removeEventListener('click', this.onWorld);
    this.btnBaseSat?.removeEventListener('click', this.onBaseSat);
    this.btnBaseStreet?.removeEventListener('click', this.onBaseStreet);
    this.keyHelpClose?.removeEventListener('click', this.closeKeyHelp);
    this.btnSidebar?.removeEventListener('click', this.toggleSidebar);
    this.backdrop?.removeEventListener('click', this.closeSidebar);
    this.narrowQuery.removeEventListener('change', this.onNarrowChange);
    this.tabsNav?.replaceChildren();
    this.chainList?.replaceChildren();
    this.tabs.clear();
    this.chainRows.clear();
  }

  private buildTabs(sites: readonly SiteDefinition[]): void {
    if (!this.tabsNav) return;
    this.tabsNav.replaceChildren();
    for (const site of sites) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'site-tab';
      button.dataset.key = site.key;
      button.textContent = site.tabLabel;
      button.addEventListener('click', this.handleTab(site.key));
      this.tabsNav.append(button);
      this.tabs.set(site.key, button);
    }
  }

  /**
   * 链路列表：从第一站到最后一站全部列出，行本身就是入口。
   * 相邻两站之间的距离挂在下行的连接线上，一眼能看出整条链路多远。
   */
  private buildChain(chain: readonly ChainRow[]): void {
    if (!this.chainList) return;
    this.chainList.replaceChildren();

    for (const row of chain) {
      const item = document.createElement('li');
      item.className = 'link-chain__item';
      item.dataset.key = row.key;

      if (row.edgeBefore) {
        const edge = document.createElement('span');
        edge.className = 'link-chain__edge';
        edge.textContent = row.edgeBefore;
        item.append(edge);
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'link-chain__station';
      button.dataset.key = row.key;
      button.addEventListener('click', this.handleTab(row.key));

      const dot = document.createElement('span');
      dot.className = 'link-chain__dot';
      const label = document.createElement('span');
      label.className = 'link-chain__label';
      label.textContent = row.label;

      button.append(dot, label);
      item.append(button);
      this.chainList.append(item);
      this.chainRows.set(row.key, item);
    }
  }

  private handleTab(key: SiteKey): () => void {
    return () => {
      this.handlers.onSelectSite(key);
      this.closeSidebar();
    };
  }

  private readonly onPrimary = (): void => this.handlers.onSelectView('primary');
  private readonly onSecondary = (): void => this.handlers.onSelectView('secondary');
  private readonly onTertiary = (): void => this.handlers.onSelectView('tertiary');
  private readonly onDevice = (): void => this.handlers.onSelectView('device');
  private readonly onWorld = (): void => this.handlers.onSelectView('world');
  private readonly onBaseSat = (): void => this.handlers.onSelectBase('satellite');
  private readonly onBaseStreet = (): void => this.handlers.onSelectBase('street');
}
