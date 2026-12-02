import type { Group, Vector3 } from 'three'

/**
 * Độ tin cậy của vị trí chân 3D.
 *
 * - `measured`: đã đo/xác minh từ CAD hoặc datasheet có kích thước cụ thể.
 * - `estimated`: ước lượng từ hình học model tham chiếu / vị trí rx-ry trong catalog.
 * - `unknown`: chưa xác định được, KHÔNG dùng để nối dây.
 */
export type PinAnchorConfidence = 'measured' | 'estimated' | 'unknown'

/** Nguồn suy ra vị trí chân 3D. */
export type PinAnchorSource =
  | 'datasheet'
  | 'catalog-rx-ry'
  | 'model-geometry'
  | 'reference-model'

/**
 * Một chân của linh kiện trong không gian cục bộ của model.
 * `pinId` phải trùng với `PinDef.id` trong hardwareCatalog.
 */
export interface ModelPinAnchor {
  pinId: string
  position: Vector3
  confidence: PinAnchorConfidence
  source: PinAnchorSource
  note?: string
}

/** Kích thước bao (world unit) và khoảng cách từ origin xuống mặt đáy model. */
export interface ModelFootprint {
  width: number
  depth: number
  height: number
  /** Offset theo trục Y từ origin model xuống điểm thấp nhất. */
  groundOffset: number
}

/** Kết quả dựng một model linh kiện đơn lẻ. */
export interface ComponentModelBuild {
  /** Type chuẩn của hardwareCatalog (đã resolve alias, ví dụ lcd2004 -> lcd2004_i2c). */
  catalogType: string
  group: Group
  /** Map pinId -> anchor cục bộ. */
  pinAnchors: Record<string, ModelPinAnchor>
  /** Các chân có trong catalog nhưng chưa xác định được anchor 3D. */
  missingPinIds: string[]
  footprint: ModelFootprint
  /** True nếu model chỉ là mô hình tham chiếu, chưa phải CAD xác minh. */
  isReferenceModel: boolean
  /** True khi không có model chuyên biệt và đang dùng placeholder hộp chung. */
  isPlaceholder?: boolean
  notes: string[]
}

/** Metadata nhẹ để palette/registry biết model có tồn tại mà không cần dựng mesh. */
export interface ComponentModelInfo {
  catalogType: string
  isReferenceModel: boolean
  isPlaceholder?: boolean
  footprint: ModelFootprint
  notes: string[]
}
