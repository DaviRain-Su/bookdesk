/** 划选浮层的锚点。x 是选区水平中心，相对宿主左上角。 */
export interface SelectionAnchor {
  x: number;
  y: number;
  flip: boolean;
}

/**
 * 书卡和全屏共用的划选浮层定位。
 * 靠近下边缘时翻到选区上方，并按半宽把中心夹在宿主里。
 */
export function placeSelectionPopover(input: {
  hostWidth: number;
  hostHeight: number;
  rectLeft: number;
  rectTop: number;
  rectWidth: number;
  rectHeight: number;
}): SelectionAnchor {
  const left = input.rectLeft + input.rectWidth / 2;
  const below = input.rectTop + input.rectHeight;
  const flip = below > input.hostHeight - 58;
  const half = 240;
  return {
    x: Math.min(Math.max(left, half), Math.max(half, input.hostWidth - half)),
    y: flip ? input.rectTop - 8 : below,
    flip,
  };
}

export const EXPLAIN_POPOVER_WIDTH = 340;

/**
 * 解释气泡比划选菜单高，单独再夹一次，避免贴边被书页裁掉。
 * left 是气泡水平中心；top 是气泡上沿。
 */
export function clampExplainPopover(input: {
  anchorX: number;
  anchorY: number;
  preferAbove: boolean;
  hostWidth: number;
  hostHeight: number;
  width?: number;
  estimatedHeight?: number;
}): { left: number; top: number; maxHeight: number; above: boolean } {
  const width = input.width ?? EXPLAIN_POPOVER_WIDTH;
  const estimated = input.estimatedHeight ?? 280;
  const margin = 8;
  const half = width / 2;
  const left = Math.min(
    Math.max(input.anchorX, half + margin),
    Math.max(half + margin, input.hostWidth - half - margin),
  );
  const spaceBelow = input.hostHeight - input.anchorY - margin;
  const spaceAbove = input.anchorY - margin;
  const above =
    input.preferAbove || (spaceBelow < Math.min(estimated, 200) && spaceAbove > spaceBelow);
  const available = Math.max(0, above ? spaceAbove : spaceBelow);
  const maxHeight = Math.max(160, Math.min(420, available - margin));
  const top = above
    ? Math.max(margin, input.anchorY - maxHeight - margin)
    : input.anchorY + margin;
  return { left, top, maxHeight, above };
}
