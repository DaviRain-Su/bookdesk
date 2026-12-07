import type { PageTurn } from "./pageKeys";

export interface WheelTurnOptions {
  /** 触发一次翻页需要累计的等效像素距离。 */
  threshold?: number;
  /** 翻页后的最小冷却时间（毫秒），防止单次手势连翻多页。 */
  cooldownMs?: number;
  /** 两次滚轮事件间隔超过该值时重置累计与惯性锁（毫秒）。 */
  idleResetMs?: number;
}

export interface WheelTurnController {
  feed: (delta: number, now: number) => PageTurn | null;
  reset: () => void;
}

/**
 * 桌面端滚轮与触控板翻页控制器：
 * - 触控板双指轻扫在 macOS 上会产生 60–120Hz 的惯性尾波，冷却期内吸收并持续忽略递减惯性；
 * - 鼠标离散滚轮刻度间隔通常 >= 60ms，冷却期结束后即可继续稳定翻页；
 * - 反向滚动或短暂停顿后立刻响应新方向。
 */
export function createWheelTurnController(
  options: WheelTurnOptions = {},
): WheelTurnController {
  const threshold = options.threshold ?? 48;
  const cooldownMs = options.cooldownMs ?? 360;
  const idleResetMs = options.idleResetMs ?? 160;

  let acc = 0;
  let lastEventAt = -Infinity;
  let lastTurnAt = -Infinity;
  let lockedDir: 1 | -1 | 0 = 0;
  let lastAbs = 0;

  return {
    feed(delta: number, now: number): PageTurn | null {
      if (!Number.isFinite(delta) || delta === 0) return null;
      const dir: 1 | -1 = delta > 0 ? 1 : -1;
      const abs = Math.abs(delta);
      const dt = now - lastEventAt;
      lastEventAt = now;

      if (dt >= idleResetMs) {
        acc = 0;
        lastAbs = 0;
        if (now - lastTurnAt >= cooldownMs) {
          lockedDir = 0;
        }
      }

      if (lockedDir !== 0) {
        if (now - lastTurnAt < cooldownMs) {
          lastAbs = abs;
          return null;
        }
        const isNewImpulse =
          dir !== lockedDir || dt >= 60 || (abs >= 18 && abs > lastAbs * 1.6);
        if (!isNewImpulse) {
          lastAbs = abs;
          return null;
        }
        lockedDir = 0;
        acc = 0;
      }

      if ((acc > 0 && dir < 0) || (acc < 0 && dir > 0)) {
        acc = 0;
      }
      acc += delta;
      lastAbs = abs;

      if (Math.abs(acc) >= threshold) {
        const turn: PageTurn = acc > 0 ? "next" : "prev";
        acc = 0;
        lastTurnAt = now;
        lockedDir = dir;
        return turn;
      }
      return null;
    },
    reset() {
      acc = 0;
      lastEventAt = -Infinity;
      lastTurnAt = -Infinity;
      lockedDir = 0;
      lastAbs = 0;
    },
  };
}

export function wheelDeltaForEvent(
  event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "metaKey" | "altKey">,
): number {
  // 保留 macOS 触控板双指捏合缩放（ctrlKey: true）和组合键行为。
  if (event.ctrlKey || event.metaKey || event.altKey) return 0;
  const raw =
    Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (!raw) return 0;
  if (event.deltaMode === 1) return raw * 24;
  if (event.deltaMode === 2) return raw * 240;
  return raw;
}

const BLOCKING_OVERLAY_SELECTOR =
  '.drawer.is-open, [role="dialog"], .toc-popover, .board-menu, .lookup-panel, .share-layer';

function hasVisibleOverlay(doc: Document, win: Window | null): boolean {
  return [...doc.querySelectorAll(BLOCKING_OVERLAY_SELECTOR)].some(
    (node) =>
      !node.closest('[inert], [aria-hidden="true"]') &&
      node.getClientRects().length > 0 &&
      win?.getComputedStyle(node).visibility !== "hidden",
  );
}

/**
 * 仅在全屏阅读模式监听滚轮/触控板翻页；画布书卡由 React Flow 接管缩放与平移，绝不绑定。
 */
export function bindWheelTurn(
  host: HTMLElement,
  isReady: () => boolean,
  turn: (direction: PageTurn) => void,
) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const surface = (host.closest(".reader-main") as HTMLElement | null) ?? host;
  const controller = createWheelTurnController();

  const handle = (event: WheelEvent, fromContents: boolean) => {
    if (event.defaultPrevented || !isReady()) return;
    if (host.closest('[inert], [aria-hidden="true"]')) return;
    if (!fromContents) {
      const target = event.target && "closest" in event.target ? (event.target as Element) : null;
      if (target?.closest(BLOCKING_OVERLAY_SELECTOR)) return;
    }
    if (hasVisibleOverlay(doc, win)) return;

    const delta = wheelDeltaForEvent(event);
    if (!delta) return;

    // 阻止阅读区域或书页 iframe 自身的弹性回弹滚动，让触控板/滚轮翻页更利落。
    // 统一使用父窗口的单调时钟，避免主文档与 iframe 各自的 timeStamp 起点不一致。
    event.preventDefault();
    const direction = controller.feed(delta, performance.now());
    if (direction) turn(direction);
  };

  const onSurfaceWheel = (event: WheelEvent) => handle(event, false);
  surface.addEventListener("wheel", onSurfaceWheel, { passive: false });

  return {
    onContentsWheel: (event: WheelEvent) => handle(event, true),
    destroy: () => {
      surface.removeEventListener("wheel", onSurfaceWheel);
      controller.reset();
    },
  };
}
