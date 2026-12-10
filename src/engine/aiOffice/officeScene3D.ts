import * as THREE from 'three'
import {
  OFFICE_ROLE_DEFINITIONS,
  OFFICE_STATUS_COLOR,
  OFFICE_STATUS_LABEL,
  getAiderUiStatusLabel,
  type OfficeRoleDefinition,
  type OfficeRoleId,
  type OfficeWorkstationSnapshot,
} from './officeRoles'

/* ==========================================================================
   Phase 2 · Lightweight Three.js AI Office 3D Scene
   --------------------------------------------------------------------------
   Dựng không gian văn phòng AI 3D nhẹ, trực quan, chuẩn kỹ thuật:
   - 8 bàn làm việc đại diện 8 vai trò kỹ thuật.
   - Màn hình CanvasTexture + đèn trạng thái phản ánh 100% trạng thái thật
     từ AgentRegistry & TaskOrchestrator.
   - KHÔNG dùng animation giả lập hoạt động của Agent.
   - Ghế trống (không có hình đại diện) tại các vai trò chưa gắn Runtime
     (`UNBOUND`), và màn hình tối + chữ DISCONNECTED khi Bridge offline.
   - Dọn sạch toàn bộ Geometry, Material và CanvasTexture khi unmount.
   ========================================================================== */

interface WorkstationVisual {
  roleId: OfficeRoleId
  root: THREE.Group
  beaconMat: THREE.MeshStandardMaterial
  selectionRing: THREE.Mesh
  selectionRingMat: THREE.MeshBasicMaterial
  screenCanvas: HTMLCanvasElement
  screenTexture: THREE.CanvasTexture
  avatarGroup: THREE.Group | null
  avatarMat: THREE.MeshStandardMaterial | null
  lastRenderSignature: string
}

function drawMonitorScreen(
  canvas: HTMLCanvasElement,
  snap: OfficeWorkstationSnapshot,
  selected: boolean,
): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const w = canvas.width
  const h = canvas.height
  const statusColor = OFFICE_STATUS_COLOR[snap.visualStatus]
  const isOffline = snap.visualStatus === 'disconnected' || snap.visualStatus === 'unavailable'

  // Nền màn hình
  ctx.fillStyle = isOffline ? '#0b111b' : '#0f172a'
  ctx.fillRect(0, 0, w, h)

  // Viền trạng thái
  ctx.strokeStyle = selected ? '#38bdf8' : statusColor
  ctx.lineWidth = selected ? 10 : 6
  ctx.strokeRect(4, 4, w - 8, h - 8)

  // Thanh trên cùng: Runtime Tag + Status Badge
  ctx.fillStyle = '#1e293b'
  ctx.fillRect(10, 10, w - 20, 44)

  ctx.fillStyle =
    snap.runtimeTag === 'LOCAL_ENGINE'
      ? '#38bdf8'
      : snap.runtimeTag === 'EXTERNAL_CLI'
        ? '#f59e0b'
        : '#94a3b8'
  ctx.font = 'bold 20px monospace'
  ctx.fillText(snap.runtimeTag, 22, 39)

  // Status pill bên phải (riêng Aider hiển thị vòng đời thật, không báo Ready trước khi xác minh LLM)
  const statusText =
    snap.agent?.provider === 'aider'
      ? getAiderUiStatusLabel(snap).toUpperCase()
      : OFFICE_STATUS_LABEL[snap.visualStatus]
  ctx.font = 'bold 19px monospace'
  const statusW = Math.min(220, ctx.measureText(statusText).width + 24)
  ctx.fillStyle = statusColor
  ctx.fillRect(w - statusW - 18, 16, statusW, 32)
  ctx.fillStyle = '#090d16'
  ctx.fillText(statusText, w - statusW - 6, 39)

  // Tên vai trò
  ctx.fillStyle = '#f8fafc'
  ctx.font = 'bold 30px sans-serif'
  ctx.fillText(snap.role.title, 22, 96)

  // Thông tin provider / agent ID thực
  ctx.fillStyle = '#94a3b8'
  ctx.font = '18px monospace'
  const subLabel = snap.agent
    ? `${snap.agent.id}${snap.agent.version ? ` · ${snap.agent.version}` : ''}`
    : 'NO RUNTIME BOUND'
  ctx.fillText(subLabel.slice(0, 38), 22, 128)

  // Đường ngăn cách
  ctx.fillStyle = '#1e293b'
  ctx.fillRect(22, 144, w - 44, 2)

  // Dòng trạng thái thật / tác vụ thật
  ctx.fillStyle = isOffline ? '#64748b' : '#e2e8f0'
  ctx.font = '20px sans-serif'
  const line1 = snap.currentTask
    ? `Task: ${snap.currentTask.title}`
    : snap.statusReason
  ctx.fillText(line1.slice(0, 38), 22, 178)

  // Số liệu thật từ AgentMetrics (không tạo số giả)
  ctx.fillStyle = '#64748b'
  ctx.font = '18px monospace'
  const metricsText = snap.agent
    ? `OK:${snap.metrics.completedTasks}  ERR:${snap.metrics.failedTasks}  CAN:${snap.metrics.cancelledTasks}`
    : 'READ-ONLY / UNBOUND'
  ctx.fillText(metricsText, 22, 224)
}

function buildWorkstation(role: OfficeRoleDefinition): WorkstationVisual {
  const root = new THREE.Group()
  root.name = `workstation:${role.roleId}`
  root.userData = { roleId: role.roleId }
  root.position.set(role.deskPosition.x, 0, role.deskPosition.z)
  root.rotation.y = role.deskPosition.rotationY

  // Vòng chọn dưới sàn
  const selectionRingMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
  })
  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(1.18, 1.32, 32),
    selectionRingMat,
  )
  selectionRing.rotation.x = -Math.PI / 2
  selectionRing.position.y = 0.015
  root.add(selectionRing)

  // Tấm đế khu vực bàn
  const padColor =
    role.expectedRuntime === 'local_engine'
      ? 0x172536
      : role.expectedRuntime === 'external_cli'
        ? 0x1e2235
        : 0x171c26
  const padMat = new THREE.MeshStandardMaterial({
    color: padColor,
    roughness: 0.9,
    metalness: 0.05,
  })
  const pad = new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.03, 1.75), padMat)
  pad.position.set(0, 0.015, 0.08)
  root.add(pad)

  // Mặt bàn & chân bàn
  const deskMat = new THREE.MeshStandardMaterial({
    color: 0x263447,
    roughness: 0.72,
    metalness: 0.12,
  })
  const legMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.6,
    metalness: 0.35,
  })
  const deskTop = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.06, 0.92), deskMat)
  deskTop.position.set(0, 0.74, -0.15)
  root.add(deskTop)

  const legOffsets: Array<[number, number]> = [
    [-0.86, -0.54],
    [0.86, -0.54],
    [-0.86, 0.24],
    [0.86, 0.24],
  ]
  for (const [lx, lz] of legOffsets) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.72, 0.06), legMat)
    leg.position.set(lx, 0.36, lz)
    root.add(leg)
  }

  // Nẹp màu phân biệt LOCAL_ENGINE vs EXTERNAL_CLI vs UNBOUND phía trước mặt bàn
  const trimColor =
    role.expectedRuntime === 'local_engine'
      ? 0x0ea5e9
      : role.expectedRuntime === 'external_cli'
        ? 0xf59e0b
        : 0x475569
  const trim = new THREE.Mesh(
    new THREE.BoxGeometry(1.88, 0.025, 0.03),
    new THREE.MeshStandardMaterial({ color: trimColor, roughness: 0.4, metalness: 0.2 }),
  )
  trim.position.set(0, 0.75, -0.61)
  root.add(trim)

  // Chân đế & khung màn hình chính
  const stand = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 0.1), legMat)
  stand.position.set(0, 0.88, -0.44)
  root.add(stand)

  const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.68, 0.05), legMat)
  bezel.position.set(0, 1.2, -0.44)
  root.add(bezel)

  // Màn hình CanvasTexture hiển thị trạng thái thật
  const screenCanvas = document.createElement('canvas')
  screenCanvas.width = 512
  screenCanvas.height = 256
  const screenTexture = new THREE.CanvasTexture(screenCanvas)
  screenTexture.colorSpace = THREE.SRGBColorSpace
  const screenMat = new THREE.MeshBasicMaterial({ map: screenTexture })
  const screenPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.18, 0.6), screenMat)
  screenPlane.position.set(0, 1.2, -0.41)
  root.add(screenPlane)

  // Bàn phím & thiết bị phụ trợ gọn trên bàn
  const keyboard = new THREE.Mesh(
    new THREE.BoxGeometry(0.54, 0.02, 0.18),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 }),
  )
  keyboard.position.set(0, 0.78, -0.04)
  root.add(keyboard)

  // Cột đèn báo trạng thái vật lý (màu khớp 100% OfficeVisualStatus)
  const beaconBase = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.08, 16), legMat)
  beaconBase.position.set(0.76, 0.81, -0.42)
  root.add(beaconBase)

  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    emissive: 0x64748b,
    emissiveIntensity: 0.35,
    roughness: 0.35,
  })
  const beaconOrb = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.22, 16), beaconMat)
  beaconOrb.position.set(0.76, 0.96, -0.42)
  root.add(beaconOrb)

  // Ghế kỹ sư
  const chairMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.8,
    metalness: 0.15,
  })
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.06, 0.5), chairMat)
  seat.position.set(0, 0.44, 0.56)
  root.add(seat)

  const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.56, 0.06), chairMat)
  backrest.position.set(0, 0.74, 0.79)
  root.add(backrest)

  const chairPost = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.42, 12), legMat)
  chairPost.position.set(0, 0.21, 0.56)
  root.add(chairPost)

  const chairFoot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 16), legMat)
  chairFoot.position.set(0, 0.03, 0.56)
  root.add(chairFoot)

  // Hình đại diện tối giản (chỉ hiển thị khi bàn có gắn runtime agent; ẩn khi UNBOUND)
  let avatarGroup: THREE.Group | null = null
  let avatarMat: THREE.MeshStandardMaterial | null = null
  if (role.agentId !== null) {
    avatarGroup = new THREE.Group()
    avatarMat = new THREE.MeshStandardMaterial({
      color: role.expectedRuntime === 'local_engine' ? 0x38bdf8 : 0x94a3b8,
      roughness: 0.55,
      metalness: 0.15,
    })
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.46, 16), avatarMat)
    torso.position.set(0, 0.72, 0.52)
    avatarGroup.add(torso)

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 18, 16), avatarMat)
    head.position.set(0, 1.09, 0.52)
    avatarGroup.add(head)

    root.add(avatarGroup)
  }

  // Gắn userData roleId lên mọi mesh con để Raycaster nhấp đâu trên bàn cũng nhận đúng role
  root.traverse((obj) => {
    obj.userData.roleId = role.roleId
  })

  return {
    roleId: role.roleId,
    root,
    beaconMat,
    selectionRing,
    selectionRingMat,
    screenCanvas,
    screenTexture,
    avatarGroup,
    avatarMat,
    lastRenderSignature: '',
  }
}

export class AiOffice3DScene {
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly renderer: THREE.WebGLRenderer

  private readonly workstations = new Map<OfficeRoleId, WorkstationVisual>()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointerNdc = new THREE.Vector2()
  private disposed = false
  private rafId: number | null = null
  private dirty = true

  private orbit = {
    theta: 0.52,
    phi: 0.96,
    radius: 13.8,
    targetX: 0,
    targetY: 0.65,
    targetZ: 0,
  }

  constructor(container: HTMLElement) {
    const width = Math.max(320, container.clientWidth)
    const height = Math.max(260, container.clientHeight)

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x0b121e)

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100)
    this.updateCameraTransform()

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'default',
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(width, height)
    container.appendChild(this.renderer.domElement)

    this.buildArchitecture()
    for (const role of OFFICE_ROLE_DEFINITIONS) {
      const ws = buildWorkstation(role)
      this.workstations.set(role.roleId, ws)
      this.scene.add(ws.root)
    }

    this.scheduleRender()
  }

  private buildArchitecture(): void {
    // Ánh sáng văn phòng kỹ thuật trung tính, không lạm dụng neon
    const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x1e293b, 0.95)
    this.scene.add(hemi)

    const dir = new THREE.DirectionalLight(0xffffff, 0.85)
    dir.position.set(7, 14, 9)
    this.scene.add(dir)

    const fill = new THREE.DirectionalLight(0x93c5fd, 0.32)
    fill.position.set(-8, 6, -6)
    this.scene.add(fill)

    // Sàn văn phòng AI 3D
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(15.4, 0.12, 9.6),
      new THREE.MeshStandardMaterial({
        color: 0x111a28,
        roughness: 0.88,
        metalness: 0.08,
      }),
    )
    floor.position.set(0, -0.06, 0)
    this.scene.add(floor)

    // Lưới sàn tinh gọn
    const grid = new THREE.GridHelper(15.0, 24, 0x253447, 0x1a2636)
    grid.position.y = 0.004
    this.scene.add(grid)

    // Dải hành lang trung tâm phân tách dãy Command/CLI (trên) và Engineering Lab (dưới)
    const aisle = new THREE.Mesh(
      new THREE.BoxGeometry(14.4, 0.01, 0.9),
      new THREE.MeshStandardMaterial({ color: 0x182538, roughness: 0.8 }),
    )
    aisle.position.set(0, 0.008, -0.1)
    this.scene.add(aisle)

    // Vách kính nhẹ phía sau phòng
    const backWall = new THREE.Mesh(
      new THREE.BoxGeometry(15.2, 2.3, 0.08),
      new THREE.MeshStandardMaterial({
        color: 0x1e2d42,
        transparent: true,
        opacity: 0.42,
        roughness: 0.25,
        metalness: 0.2,
      }),
    )
    backWall.position.set(0, 1.15, -4.65)
    this.scene.add(backWall)

    // Khung nhôm tối giản của vách sau
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.5,
      metalness: 0.4,
    })
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(13.48, 0.08, 0.12), frameMat)
    topRail.position.set(0, 2.32, -4.65)
    this.scene.add(topRail)
  }

  private updateCameraTransform(): void {
    const { theta, phi, radius, targetX, targetY, targetZ } = this.orbit
    const sinPhi = Math.sin(phi)
    this.camera.position.set(
      targetX + radius * sinPhi * Math.sin(theta),
      targetY + radius * Math.cos(phi),
      targetZ + radius * sinPhi * Math.cos(theta),
    )
    this.camera.lookAt(targetX, targetY, targetZ)
  }

  orbitBy(deltaX: number, deltaY: number): void {
    this.orbit.theta -= deltaX * 0.0075
    this.orbit.phi = Math.max(0.28, Math.min(1.42, this.orbit.phi - deltaY * 0.0065))
    this.updateCameraTransform()
    this.scheduleRender()
  }

  panBy(deltaX: number, deltaY: number): void {
    const scale = this.orbit.radius * 0.0014
    const cos = Math.cos(this.orbit.theta)
    const sin = Math.sin(this.orbit.theta)
    this.orbit.targetX = Math.max(-5, Math.min(5, this.orbit.targetX - (deltaX * cos + deltaY * sin) * scale))
    this.orbit.targetZ = Math.max(-4, Math.min(4, this.orbit.targetZ - (-deltaX * sin + deltaY * cos) * scale))
    this.updateCameraTransform()
    this.scheduleRender()
  }

  zoomBy(deltaY: number): void {
    this.orbit.radius = Math.max(5.5, Math.min(24, this.orbit.radius + deltaY * 0.008))
    this.updateCameraTransform()
    this.scheduleRender()
  }

  resetCamera(): void {
    this.orbit = {
      theta: 0.52,
      phi: 0.96,
      radius: 13.8,
      targetX: 0,
      targetY: 0.65,
      targetZ: 0,
    }
    this.updateCameraTransform()
    this.scheduleRender()
  }

  focusRole(roleId: OfficeRoleId): void {
    const def = OFFICE_ROLE_DEFINITIONS.find((r) => r.roleId === roleId)
    if (!def) return
    this.orbit.targetX = def.deskPosition.x * 0.65
    this.orbit.targetZ = def.deskPosition.z * 0.65
    this.orbit.radius = Math.min(this.orbit.radius, 9.8)
    this.updateCameraTransform()
    this.scheduleRender()
  }

  resize(width: number, height: number): void {
    if (this.disposed || width < 10 || height < 10) return
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(width, height)
    this.scheduleRender()
  }

  /**
   * Cập nhật màu đèn trạng thái & màn hình 3D theo dữ liệu thật từ Registry/Orchestrator.
   * Không có bất kỳ animation giả lập nào.
   */
  syncWorkstations(
    snapshots: OfficeWorkstationSnapshot[],
    selectedRoleId: OfficeRoleId | null,
  ): void {
    let changed = false

    for (const snap of snapshots) {
      const ws = this.workstations.get(snap.role.roleId)
      if (!ws) continue

      const isSelected = snap.role.roleId === selectedRoleId
      const signature = [
        snap.visualStatus,
        snap.runtimeTag,
        snap.currentTask?.id ?? '',
        snap.currentTask?.title ?? '',
        snap.statusReason,
        snap.metrics.completedTasks,
        snap.metrics.failedTasks,
        snap.metrics.cancelledTasks,
        snap.agent?.version ?? '',
        isSelected ? '1' : '0',
      ].join('|')

      if (ws.lastRenderSignature === signature) continue
      ws.lastRenderSignature = signature
      changed = true

      const hexColor = new THREE.Color(OFFICE_STATUS_COLOR[snap.visualStatus])
      ws.beaconMat.color.copy(hexColor)
      ws.beaconMat.emissive.copy(hexColor)
      ws.beaconMat.emissiveIntensity =
        snap.visualStatus === 'running'
          ? 0.9
          : snap.visualStatus === 'disconnected' || snap.visualStatus === 'unavailable'
            ? 0.08
            : 0.35

      ws.selectionRingMat.opacity = isSelected ? 0.9 : 0

      if (ws.avatarMat) {
        const offline =
          snap.visualStatus === 'disconnected' || snap.visualStatus === 'unavailable'
        ws.avatarMat.color.set(
          offline
            ? 0x334155
            : snap.visualStatus === 'running'
              ? 0x60a5fa
              : snap.runtimeTag === 'LOCAL_ENGINE'
                ? 0x38bdf8
                : 0xfbbf24,
        )
        ws.avatarMat.opacity = offline ? 0.45 : 1
        ws.avatarMat.transparent = offline
      }

      drawMonitorScreen(ws.screenCanvas, snap, isSelected)
      ws.screenTexture.needsUpdate = true
    }

    if (changed) {
      this.scheduleRender()
    }
  }

  pickRoleAtClientPoint(clientX: number, clientY: number): OfficeRoleId | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointerNdc, this.camera)

    const targets = Array.from(this.workstations.values()).map((ws) => ws.root)
    const hits = this.raycaster.intersectObjects(targets, true)
    for (const hit of hits) {
      const roleId = hit.object.userData?.roleId as OfficeRoleId | undefined
      if (roleId) return roleId
    }
    return null
  }

  private scheduleRender(): void {
    if (this.disposed) return
    this.dirty = true
    if (this.rafId !== null) return
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null
      if (this.disposed || !this.dirty) return
      this.dirty = false
      this.renderer.render(this.scene, this.camera)
    })
  }

  dispose(): void {
    this.disposed = true
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose()
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose())
        } else {
          obj.material.dispose()
        }
      }
    })
    for (const ws of this.workstations.values()) {
      ws.screenTexture.dispose()
    }
    this.workstations.clear()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
