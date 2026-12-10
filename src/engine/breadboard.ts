import type { PlacedPart } from '../types/lab'

/* ==========================================================================
   MB-102 breadboard electrical model
   --------------------------------------------------------------------------
   Tọa độ dưới đây là nguồn duy nhất cho cả phần vẽ lỗ và phần phân giải dây.
   Nhờ vậy một lỗ luôn có cùng danh tính khi breadboard bị di chuyển, và các
   lỗ thuộc cùng một hàng điện (terminal strip / power rail) dùng chung node.
   ========================================================================== */

export const BREADBOARD_COLUMNS = 30
export const BREADBOARD_ROWS = 10
export const BREADBOARD_WIDTH = 320
export const BREADBOARD_HEIGHT = 205

export type BreadboardRail = 'top-pos' | 'top-neg' | 'bottom-pos' | 'bottom-neg'
export type BreadboardHoleKind = 'terminal' | 'rail'

export interface BreadboardHole {
  /** ID ổn định, không phụ thuộc vị trí breadboard. */
  id: string
  kind: BreadboardHoleKind
  /** Nhóm điện; mọi lỗ cùng group là một node ERC. */
  group: string
  groupLabel: string
  /** Nhãn tương thích với project cũ, ví dụ BB(1,1). */
  label: string
  col: number
  row?: number
  rail?: BreadboardRail
  /** Tọa độ tuyệt đối trên canvas. */
  x: number
  y: number
}

const COLUMN_LEFT = 20
const COLUMN_RIGHT = BREADBOARD_WIDTH - COLUMN_LEFT
const COLUMN_STEP = (COLUMN_RIGHT - COLUMN_LEFT) / (BREADBOARD_COLUMNS - 1)

const UPPER_ROW_Y = [56, 68, 80, 92, 104]
const LOWER_ROW_Y = [122, 134, 146, 158, 170]
const RAIL_Y: Record<BreadboardRail, number> = {
  'top-pos': 24,
  'top-neg': 36,
  'bottom-pos': 184,
  'bottom-neg': 196,
}

const RAIL_LABEL: Record<BreadboardRail, string> = {
  'top-pos': 'Rail + trên',
  'top-neg': 'Rail − trên',
  'bottom-pos': 'Rail + dưới',
  'bottom-neg': 'Rail − dưới',
}

function columnX(col: number): number {
  return COLUMN_LEFT + (col - 1) * COLUMN_STEP
}

function terminalY(row: number): number {
  return row <= 5 ? UPPER_ROW_Y[row - 1] : LOWER_ROW_Y[row - 6]
}

/** Node ERC ổn định cho một nhóm điện của breadboard. */
export function breadboardHoleNode(partId: number, group: string): string {
  return `bb:${partId}:${group}`
}

/** Node ERC của lỗ breadboard, đã bao gồm partId. */
export function breadboardHoleNodeForHole(partId: number, hole: BreadboardHole): string {
  return breadboardHoleNode(partId, hole.group)
}

/**
 * Sinh toàn bộ lỗ của một breadboard MB-102.
 *
 * - 30 cột × 10 hàng terminal, nửa trên (1–5) và nửa dưới (6–10) tách nhau.
 * - 4 rail nguồn: +/− trên và +/− dưới; mỗi rail là một nhóm điện duy nhất.
 */
export function getBreadboardHoles(part: PlacedPart): BreadboardHole[] {
  const holes: BreadboardHole[] = []

  for (let col = 1; col <= BREADBOARD_COLUMNS; col += 1) {
    const x = part.x + columnX(col)

    for (let row = 1; row <= BREADBOARD_ROWS; row += 1) {
      const half = row <= 5 ? 'top' : 'bottom'
      holes.push({
        id: `hole:col:${col}:row:${row}`,
        kind: 'terminal',
        group: `strip:col:${col}:${half}`,
        groupLabel: `Cột ${col} · nửa ${half === 'top' ? 'trên' : 'dưới'}`,
        label: `BB(${col},${row})`,
        col,
        row,
        x,
        y: part.y + terminalY(row),
      })
    }

    for (const rail of Object.keys(RAIL_Y) as BreadboardRail[]) {
      holes.push({
        id: `hole:rail:${rail}:${col}`,
        kind: 'rail',
        group: `rail:${rail}`,
        groupLabel: RAIL_LABEL[rail],
        label: `RAIL(${rail},${col})`,
        col,
        rail,
        x,
        y: part.y + RAIL_Y[rail],
      })
    }
  }

  return holes
}

/** Tìm lỗ theo ID ổn định. */
export function getBreadboardHole(
  part: PlacedPart,
  holeId: string | undefined,
): BreadboardHole | undefined {
  if (!holeId) return undefined
  return getBreadboardHoles(part).find((hole) => hole.id === holeId)
}

/** Đọc nhãn cũ dạng BB(col,row) từ project trước bản nâng cấp. */
export function parseLegacyBreadboardLabel(label: string | undefined): {
  col: number
  row: number
} | null {
  if (!label) return null
  const match = /^BB\(\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(label.trim())
  if (!match) return null
  const col = Number(match[1])
  const row = Number(match[2])
  if (
    !Number.isInteger(col) ||
    !Number.isInteger(row) ||
    col < 1 ||
    col > BREADBOARD_COLUMNS ||
    row < 1 ||
    row > BREADBOARD_ROWS
  ) {
    return null
  }
  return { col, row }
}

/**
 * Phân giải endpoint breadboard theo thứ tự:
 * holeId mới → nhãn BB(col,row) cũ → lỗ gần tọa độ nhất (dung sai nhỏ).
 */
export function resolveBreadboardHole(
  part: PlacedPart,
  holeId?: string,
  pinLabel?: string,
  x?: number,
  y?: number,
  tolerance = 7,
): BreadboardHole | undefined {
  const byId = getBreadboardHole(part, holeId)
  if (byId) return byId

  const legacy = parseLegacyBreadboardLabel(pinLabel)
  if (legacy) {
    return getBreadboardHole(part, `hole:col:${legacy.col}:row:${legacy.row}`)
  }

  if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
    let nearest: BreadboardHole | undefined
    let bestDistance = Number.POSITIVE_INFINITY
    for (const hole of getBreadboardHoles(part)) {
      const distance = Math.hypot(hole.x - x, hole.y - y)
      if (distance < bestDistance) {
        bestDistance = distance
        nearest = hole
      }
    }
    if (nearest && bestDistance <= tolerance) return nearest
  }

  return undefined
}
