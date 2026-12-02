import * as THREE from 'three'
import type { Part3DTransform, PlacedPart } from '../types/lab'

/** Tỉ lệ quy đổi tạm thời từ pixel layout 2D sang world unit khi project cũ chưa có pos3d. */
export const DEFAULT_2D_TO_3D_SCALE = 0.02

/** Độ cao mặc định cho linh kiện khi suy layout 3D từ 2D (tránh chìm hoàn toàn dưới mặt phẳng). */
export const DEFAULT_PART_3D_Y = 0.12

/** Tâm tham chiếu của canvas 2D dùng khi suy layout 3D từ project cũ. */
export const DEFAULT_2D_CENTER_X = 400
export const DEFAULT_2D_CENTER_Y = 300

const DEGREES_TO_RADIANS = Math.PI / 180

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** Chuẩn hoá transform 3D, điền mặc định 0 cho các trường còn thiếu. */
export function normalizePart3DTransform(input: Partial<Part3DTransform> = {}): Part3DTransform {
  return {
    x: finiteOr(input.x, 0),
    y: finiteOr(input.y, 0),
    z: finiteOr(input.z, 0),
    rotationX: finiteOr(input.rotationX, 0),
    rotationY: finiteOr(input.rotationY, 0),
    rotationZ: finiteOr(input.rotationZ, 0),
  }
}

/**
 * Suy layout 3D tạm thời từ layout 2D cho project cũ chưa có `pos3d`.
 * Đây chỉ là fallback hiển thị, không phải vị trí cơ khí đã xác minh.
 * Góc xoay 2D (`rotation`, quanh trục Z của canvas) được ánh xạ sang `rotationY` trong 3D.
 */
export function derivePart3DTransformFrom2D(part: PlacedPart): Part3DTransform {
  return {
    x: (part.x - DEFAULT_2D_CENTER_X) * DEFAULT_2D_TO_3D_SCALE,
    y: DEFAULT_PART_3D_Y,
    z: (part.y - DEFAULT_2D_CENTER_Y) * DEFAULT_2D_TO_3D_SCALE,
    rotationX: 0,
    rotationY: part.rotation ?? 0,
    rotationZ: 0,
  }
}

/** Trả về transform 3D thật nếu có, ngược lại suy ra từ layout 2D. */
export function resolvePart3DTransform(part: PlacedPart): Part3DTransform {
  return part.pos3d ? normalizePart3DTransform(part.pos3d) : derivePart3DTransformFrom2D(part)
}

/** Tạo Euler (đơn vị radian) từ transform độ. Thứ tự YXZ phù hợp đặt linh kiện trên mặt bàn. */
export function createPart3DRotation(transform: Part3DTransform): THREE.Euler {
  return new THREE.Euler(
    finiteOr(transform.rotationX, 0) * DEGREES_TO_RADIANS,
    finiteOr(transform.rotationY, 0) * DEGREES_TO_RADIANS,
    finiteOr(transform.rotationZ, 0) * DEGREES_TO_RADIANS,
    'YXZ',
  )
}

/** Ma trận biến đổi local -> world của một part. */
export function createPart3DMatrix(transform: Part3DTransform): THREE.Matrix4 {
  const rotation = new THREE.Quaternion().setFromEuler(createPart3DRotation(transform))
  return new THREE.Matrix4().compose(
    new THREE.Vector3(transform.x, transform.y, transform.z),
    rotation,
    new THREE.Vector3(1, 1, 1),
  )
}

/** Chuyển một điểm local của model sang world theo transform của part. */
export function localPointToWorld(
  localPoint: THREE.Vector3,
  transform: Part3DTransform,
): THREE.Vector3 {
  return localPoint.clone().applyMatrix4(createPart3DMatrix(transform))
}

/** Áp transform vào một Object3D (dùng cho group model trong scene). */
export function applyPart3DTransform(object: THREE.Object3D, transform: Part3DTransform): void {
  object.position.set(transform.x, transform.y, transform.z)
  object.rotation.set(
    finiteOr(transform.rotationX, 0) * DEGREES_TO_RADIANS,
    finiteOr(transform.rotationY, 0) * DEGREES_TO_RADIANS,
    finiteOr(transform.rotationZ, 0) * DEGREES_TO_RADIANS,
    'YXZ',
  )
  object.updateMatrixWorld(true)
}
