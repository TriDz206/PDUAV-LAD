import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Box, Cuboid, Layers } from 'lucide-react'
import type {
  HardwareComponent,
  PlacedPart,
  SimulationState,
  Wire,
} from '../types/lab'
import { ThreeDView } from './ThreeDView'
import { CircuitBuilder3D } from './CircuitBuilder3D'
import './threeBuilder.css'

type ThreeDWorkspaceMode = 'viewer' | 'builder'

interface ThreeDWorkspaceProps {
  sim: SimulationState
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  setParts: Dispatch<SetStateAction<PlacedPart[]>>
  wires: Wire[]
  setWires: Dispatch<SetStateAction<Wire[]>>
}

/**
 * Vỏ chuyển đổi Viewer / Builder cho tab Thiết kế 3D.
 *
 * - Viewer: giữ nguyên `ThreeDView` và 5 chế độ hiện có.
 * - Builder: lắp ráp linh kiện trên bàn 3D, dùng chung state `parts` với tab Sơ đồ.
 *
 * Khi chuyển chế độ, component còn lại được unmount để tránh hai WebGL context
 * chạy song song và tránh thao tác Builder ảnh hưởng tới Viewer.
 */
export function ThreeDWorkspace({
  sim,
  catalog,
  parts,
  setParts,
  wires,
  setWires,
}: ThreeDWorkspaceProps) {
  const [mode, setMode] = useState<ThreeDWorkspaceMode>('viewer')

  return (
    <>
      <div className="cb3d-modebar no-print">
        <div className="cb3d-modebar-title">
          {mode === 'viewer' ? <Layers size={15} /> : <Cuboid size={15} />}
          <span>{mode === 'viewer' ? '3D Viewer' : 'Circuit Builder 3D'}</span>
          <small>
            {mode === 'viewer'
              ? 'Mô hình lắp ráp / linh kiện / PCB / render / exploded'
              : 'Bố trí linh kiện, nối dây pin-to-pin và xem pin anchor'}
          </small>
        </div>
        <div className="segmented-control" role="group" aria-label="Chế độ thiết kế 3D">
          <button
            className={mode === 'viewer' ? 'active' : ''}
            onClick={() => setMode('viewer')}
            title="Xem mô hình 3D hiện có"
          >
            <Layers size={14} /> Viewer
          </button>
          <button
            className={mode === 'builder' ? 'active' : ''}
            onClick={() => setMode('builder')}
            title="Bố trí linh kiện trên bàn 3D"
          >
            <Box size={14} /> Builder
          </button>
        </div>
      </div>

      {mode === 'viewer' ? (
        <ThreeDView sim={sim} />
      ) : (
        <CircuitBuilder3D
          catalog={catalog}
          parts={parts}
          setParts={setParts}
          wires={wires}
          setWires={setWires}
        />
      )}
    </>
  )
}
