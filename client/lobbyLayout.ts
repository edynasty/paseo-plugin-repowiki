export const LOBBY_CONTENT_MAX_WIDTH = 1160;
export const LOBBY_GRID_GAP = 12;

/**
 * Computes the responsive card column count for the Repo Wiki lobby grid so
 * every card keeps a comfortable minimum width without ragged trailing rows.
 */
export function getLobbyGridColumns(
  containerWidth: number,
  compact: boolean,
): number {
  if (compact) return 1;
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 3;
  if (containerWidth < 640) return 1;
  if (containerWidth < 940) return 2;
  return 3;
}

/**
 * Splits a flat item list into fixed-size rows so flexbox rows with trailing
 * spacers align every column edge from top to bottom.
 */
export function chunkLobbyRows<T>(
  items: readonly T[],
  columns: number,
): T[][] {
  const safeCols = Math.max(1, Math.floor(Number.isFinite(columns) ? columns : 1));
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += safeCols) {
    rows.push(items.slice(i, i + safeCols));
  }
  return rows;
}
