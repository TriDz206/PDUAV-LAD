import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Box, Cuboid, Layers } from 'lucide-react'
import type {
  HardwareComponent,
  PlacedPart,
  ProjectBundle,
  SimulationState,
  Wire,
} from '../types/lab'
import { ThreeDView } from './ThreeDView'
import { CircuitBuilder3D } from './CircuitBuilder3D'
import './threeBuilder.css'

type ThreeDWorkspaceMode = 'builder' | 'viewer'

interface ThreeDWorkspaceProps {
  sim: SimulationState
  projectName: string
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  setParts: Dispatch<SetStateAction<PlacedPart[]>>
  wires: Wire[]
  setWires: Dispatch<SetStateAction<Wire[]>>
  onNewProject: () => void
  onSaveProject: () => void
  onLoadProjectBundle: (bundle: ProjectBundle) => void
  onLoadPreset: () => void
  onToggleRun: () => void
  onGenerateCodeFromCircuit: () => void
}

/**
 * Vỏ chuyển đổi Circuit Builder 3D (mặc định) và 3D Viewer (tách riêng).
 *
 * - Builder: bàn thiết kế 3D trống mặc định, tự chọn linh kiện, bố trí, đấu dây, ERC, Undo/Redo.
 * - Viewer: giữ nguyên `ThreeDView` với Assembly / Component 3D / PCB / Product Rendering / Exploded View.
 *
 * Khi chuyển chế độ, component còn lại được unmount để tránh hai WebGL context chạy song song.
 */
export function ThreeDWorkspace({
  sim,
  projectName,
  catalog,
  parts,
  setParts,
  wires,
  setWires,
  onNewProject,
  onSaveProject,
  onLoadProjectBundle,
  onLoadPreset,
  onToggleRun,
  onGenerateCodeFromCircuit,
}: ThreeDWorkspaceProps) {
  const [mode, setMode] = useState<ThreeDWorkspaceMode>('viewer')

  return (
    <>
      <div className="cb3d-modebar no-print">
        <div className="cb3d-modebar-title">
          {mode === 'viewer' ? <Layers size={15} /> : <Cuboid size={15} />}
          <span>{mode === 'viewer' ? 'Thiết Kế PCB 3D (Altium Style)' : 'Circuit Builder 3D'}</span>
        </div>
        <div className="segmented-control" role="group" aria-label="Chế độ thiết kế 3D">
          <button
            className={mode === 'viewer' ? 'active' : ''}
            onClick={() => setMode('viewer')}
            title="Xem bo mạch PCB 3D chuẩn Altium & chuyển ảnh thật linh kiện sang 3D"
          >
            <Layers size={14} /> PCB 3D &amp; Ảnh → 3D
          </button>
          <button
            className={mode === 'builder' ? 'active' : ''}
            onClick={() => setMode('builder')}
            title="Bàn lắp ráp linh kiện 3D tự do"
          >
            <Box size={14} /> Circuit Builder
          </button>
        </div>
      </div>

      {mode === 'builder' ? (
        <CircuitBuilder3D
          sim={sim}
          projectName={projectName}
          catalog={catalog}
          parts={parts}
          setParts={setParts}
          wires={wires}
          setWires={setWires}
          onNewProject={onNewProject}
          onSaveProject={onSaveProject}
          onLoadProjectBundle={onLoadProjectBundle}
          onLoadPreset={onLoadPreset}
          onToggleRun={onToggleRun}
          onGenerateCodeFromCircuit={onGenerateCodeFromCircuit}
        />
      ) : (
        <ThreeDView sim={sim} />
      )}
    </>
  )
}
