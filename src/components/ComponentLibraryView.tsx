import { useState } from 'react'
import { Download, ImageOff, Plus, Search, Upload, X } from 'lucide-react'
import type { HardwareComponent } from '../types/lab'

interface ComponentLibraryViewProps {
  catalog: HardwareComponent[]
  onAddComponent: (comp: HardwareComponent) => void
  onInsertToCircuit: (comp: HardwareComponent) => void
}

export function ComponentLibraryView({
  catalog,
  onAddComponent,
  onInsertToCircuit,
}: ComponentLibraryViewProps) {
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL')
  const [scopeFilter, setScopeFilter] = useState<'all' | 'real' | 'classic' | 'custom'>('all')
  const [detail, setDetail] = useState<HardwareComponent | null>(null)
  const [showAddModal, setShowAddModal] = useState(false)

  // New component form state
  const [newName, setNewName] = useState('')
  const [newModel, setNewModel] = useState('')
  const [newMfr, setNewMfr] = useState('')
  const [newCat, setNewCat] = useState<HardwareComponent['category']>('Cảm biến')
  const [newVoltage, setNewVoltage] = useState('3.3V / 5VDC')
  const [newCurrent, setNewCurrent] = useState('20 mA')
  const [newInterface, setNewInterface] = useState('I2C / Digital')
  const [newSummary, setNewSummary] = useState('')
  const [newFrontUrl, setNewFrontUrl] = useState('')
  const [newBackUrl, setNewBackUrl] = useState('')
  const [newPinList, setNewPinList] = useState('VCC,GND,SDA,SCL')

  const categories = Array.from(new Set(catalog.map((c) => c.category)))

  const filtered = catalog.filter((item) => {
    const q = search.trim().toLowerCase()
    const matchText =
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.model.toLowerCase().includes(q) ||
      item.manufacturer.toLowerCase().includes(q) ||
      item.summary.toLowerCase().includes(q)
    const matchCat = categoryFilter === 'ALL' || item.category === categoryFilter
    const matchScope =
      scopeFilter === 'all' ||
      (scopeFilter === 'real' && item.isRealProjectPart) ||
      (scopeFilter === 'classic' && !item.isRealProjectPart && !item.isCustom) ||
      (scopeFilter === 'custom' && Boolean(item.isCustom))
    return matchText && matchCat && matchScope
  })

  const handleCreateComponent = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newName.trim() || !newModel.trim()) return
    const pinNames = newPinList
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    const id = `custom-${Date.now()}`
    const created: HardwareComponent = {
      id,
      type: id,
      model: newModel.trim(),
      name: newName.trim(),
      manufacturer: newMfr.trim() || 'User Defined',
      category: newCat,
      isRealProjectPart: true,
      isCustom: true,
      summary: newSummary.trim() || 'Linh kiện mở rộng do người dùng thêm vào thư viện.',
      voltage: newVoltage.trim(),
      current: newCurrent.trim(),
      interfaceType: newInterface.trim(),
      specs: [`Model: ${newModel.trim()}`, `Giao tiếp: ${newInterface.trim()}`],
      pinoutTable: pinNames.map((p) => ({
        pin: p,
        functionName: p,
        voltage: newVoltage.trim(),
        note: 'User defined pin',
      })),
      libraries: [],
      usageGuide: ['Linh kiện người dùng tự khai báo.'],
      datasheetNotes: 'Tạo bởi người dùng trong thư viện mở rộng.',
      images: {
        front: newFrontUrl.trim() || undefined,
        back: newBackUrl.trim() || undefined,
        sourceDirNote: 'Custom Component',
        cadStatus: 'REFERENCE-BASED MODEL / NOT VERIFIED CAD',
      },
      width: 120,
      height: 92,
      pins: pinNames.map((p, idx) => ({
        id: `pin-${idx}`,
        label: p,
        role: p.toUpperCase().includes('GND')
          ? 'GND'
          : p.toUpperCase().includes('3V')
            ? 'VCC_3V3'
            : p.toUpperCase().includes('5V') || p.toUpperCase().includes('VCC')
              ? 'VCC_5V'
              : 'GPIO',
        voltage: '3.3V/5V',
        direction: 'BIDIR',
        rx: (idx + 1) / (pinNames.length + 1),
        ry: 0.94,
      })),
    }

    onAddComponent(created)
    setShowAddModal(false)
    setNewName('')
    setNewModel('')
    setNewSummary('')
  }

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result))
        const list = Array.isArray(parsed) ? parsed : [parsed]
        for (const item of list) {
          if (item && item.name && item.model) {
            onAddComponent({
              ...item,
              id: item.id || `imp-${Date.now()}-${Math.random()}`,
              type: item.type || `imp-${Date.now()}`,
              isCustom: true,
              isRealProjectPart: true,
            })
          }
        }
      } catch {
        // Ignore invalid JSON silently; keep app stable
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleExportLibrary = () => {
    const blob = new Blob([JSON.stringify(catalog, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'pduav-hardware-library.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div>
          <h2>Thư Viện Linh Kiện Kỹ Thuật</h2>
          <p className="view-subtitle">
            Quản lý thông số, ảnh thực tế trước/sau, pinout, thư viện lập trình và mở rộng linh kiện mới ({catalog.length} mục).
          </p>
        </div>

        <div className="control-cluster">
          <button className="btn-primary" onClick={() => setShowAddModal(true)}>
            <Plus size={14} /> Thêm linh kiện
          </button>
          <label className="btn-secondary file-btn">
            <Upload size={14} /> Nhập JSON
            <input type="file" accept=".json" onChange={handleImportJson} hidden />
          </label>
          <button className="btn-secondary" onClick={handleExportLibrary}>
            <Download size={14} /> Xuất thư viện
          </button>
        </div>
      </div>

      <div className="library-filter-bar eng-panel">
        <div className="search-input-wrap">
          <Search size={15} />
          <input
            placeholder="Tìm theo tên, model (Vietduino, MKE-B03, BH1750, MKE-M05...)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="ALL">Tất cả danh mục</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
        <div className="segmented-control">
          <button className={scopeFilter === 'all' ? 'active' : ''} onClick={() => setScopeFilter('all')}>
            Tất cả
          </button>
          <button className={scopeFilter === 'real' ? 'active' : ''} onClick={() => setScopeFilter('real')}>
            Linh kiện dự án
          </button>
          <button className={scopeFilter === 'classic' ? 'active' : ''} onClick={() => setScopeFilter('classic')}>
            Cơ bản
          </button>
          <button className={scopeFilter === 'custom' ? 'active' : ''} onClick={() => setScopeFilter('custom')}>
            Tùy chỉnh
          </button>
        </div>
      </div>

      <div className="library-cards-grid">
        {filtered.map((item) => (
          <div key={item.id} className="eng-panel lib-card">
            <div className="lib-card-media" onClick={() => setDetail(item)}>
              {item.images.front ? (
                <img src={item.images.front} alt={item.name} />
              ) : (
                <div className="missing-photo-inline">
                  <ImageOff size={20} />
                  <span>{item.isRealProjectPart ? 'Chưa có ảnh thật' : 'Sơ đồ ký hiệu'}</span>
                </div>
              )}
            </div>
            <div className="lib-card-body">
              <div className="row-between">
                <span className="cat-tag">{item.category}</span>
                {item.isRealProjectPart && <span className="real-tag">DỰ ÁN</span>}
              </div>
              <h4>{item.name}</h4>
              <div className="muted-sub mono">{item.model}</div>
              <p className="lib-summary">{item.summary}</p>
              <div className="lib-specs-mini">
                <span>⚡ {item.voltage}</span>
                <span>🔌 {item.pins.length} chân</span>
              </div>
            </div>
            <div className="lib-card-actions">
              <button className="btn-secondary" onClick={() => setDetail(item)}>
                Chi tiết
              </button>
              <button className="btn-primary" onClick={() => onInsertToCircuit(item)}>
                + Vào sơ đồ
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Component Detail Modal */}
      {detail && (
        <div className="modal-backdrop" onClick={() => setDetail(null)}>
          <div className="modal-dialog large" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>{detail.name} — {detail.model}</h3>
                <span className="muted-sub">
                  {detail.manufacturer} · {detail.images.cadStatus}
                </span>
              </div>
              <button className="icon-close" onClick={() => setDetail(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div className="detail-photos-strip">
                {[
                  { label: 'Mặt trước (Thực tế)', url: detail.images.front },
                  { label: 'Mặt sau (Thực tế)', url: detail.images.back },
                  { label: 'Lắp ráp / Sơ đồ', url: detail.images.assembly || detail.images.pinout },
                  { label: 'Render kỹ thuật', url: detail.images.renderBoth || detail.images.renderAngle },
                ].map((slot) => (
                  <div className="detail-photo-slot" key={slot.label}>
                    <small>{slot.label}</small>
                    {slot.url ? (
                      <img src={slot.url} alt={slot.label} />
                    ) : (
                      <div className="missing-photo-slot">Chưa có ảnh</div>
                    )}
                  </div>
                ))}
              </div>

              <div className="detail-two-col">
                <div>
                  <h4>Thông số kỹ thuật</h4>
                  <ul>
                    <li><strong>Điện áp:</strong> {detail.voltage}</li>
                    <li><strong>Dòng điện:</strong> {detail.current}</li>
                    <li><strong>Giao tiếp:</strong> {detail.interfaceType}</li>
                    {detail.specs.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>

                  <h4>Thư viện lập trình & Hướng dẫn</h4>
                  <p className="mono">
                    {detail.libraries.length > 0 ? detail.libraries.join(', ') : 'Không yêu cầu thư viện ngoài'}
                  </p>
                  <ul>
                    {detail.usageGuide.map((g) => (
                      <li key={g}>{g}</li>
                    ))}
                  </ul>
                </div>

                <div>
                  <h4>Bảng Pinout & Ghi chú Datasheet</h4>
                  <p className="muted-sub">{detail.datasheetNotes}</p>
                  {detail.pinoutTable.length > 0 ? (
                    <table className="eng-table">
                      <thead>
                        <tr>
                          <th>Chân</th>
                          <th>Chức năng</th>
                          <th>GPIO</th>
                          <th>Ghi chú</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.pinoutTable.map((r) => (
                          <tr key={r.pin}>
                            <td className="mono">{r.pin}</td>
                            <td>{r.functionName}</td>
                            <td className="mono">{r.esp32Gpio || '-'}</td>
                            <td>{r.note}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="muted-sub">Linh kiện cơ bản ({detail.pins.length} chân).</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add New Component Modal */}
      {showAddModal && (
        <div className="modal-backdrop" onClick={() => setShowAddModal(false)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Thêm Linh Kiện Mới Vào Thư Viện</h3>
              <button className="icon-close" onClick={() => setShowAddModal(false)}>
                <X size={18} />
              </button>
            </div>
            <form className="modal-body form-grid" onSubmit={handleCreateComponent}>
              <label>
                Tên linh kiện *
                <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="VD: Cảm biến độ ẩm đất MKE-S09" />
              </label>
              <label>
                Model *
                <input required value={newModel} onChange={(e) => setNewModel(e.target.value)} placeholder="VD: MKE-S09" />
              </label>
              <label>
                Nhà sản xuất
                <input value={newMfr} onChange={(e) => setNewMfr(e.target.value)} placeholder="VD: MakerEDU" />
              </label>
              <label>
                Danh mục
                <select value={newCat} onChange={(e) => setNewCat(e.target.value as HardwareComponent['category'])}>
                  <option value="Cảm biến">Cảm biến</option>
                  <option value="Vi điều khiển">Vi điều khiển</option>
                  <option value="Mạch mở rộng">Mạch mở rộng</option>
                  <option value="Hiển thị & Nhập liệu">Hiển thị & Nhập liệu</option>
                  <option value="Đóng cắt & Chiếu sáng">Đóng cắt & Chiếu sáng</option>
                  <option value="Nguồn">Nguồn</option>
                </select>
              </label>
              <label>
                Điện áp
                <input value={newVoltage} onChange={(e) => setNewVoltage(e.target.value)} />
              </label>
              <label>
                Dòng điện
                <input value={newCurrent} onChange={(e) => setNewCurrent(e.target.value)} />
              </label>
              <label>
                Chuẩn giao tiếp
                <input value={newInterface} onChange={(e) => setNewInterface(e.target.value)} placeholder="VD: I2C / Digital / Analog" />
              </label>
              <label>
                Danh sách chân (cách nhau dấu phẩy)
                <input value={newPinList} onChange={(e) => setNewPinList(e.target.value)} />
              </label>
              <label className="full-span">
                Đường dẫn ảnh mặt trước (tùy chọn)
                <input value={newFrontUrl} onChange={(e) => setNewFrontUrl(e.target.value)} placeholder="/hardware/..." />
              </label>
              <label className="full-span">
                Đường dẫn ảnh mặt sau (tùy chọn)
                <input value={newBackUrl} onChange={(e) => setNewBackUrl(e.target.value)} placeholder="/hardware/..." />
              </label>
              <label className="full-span">
                Mô tả kỹ thuật
                <textarea rows={3} value={newSummary} onChange={(e) => setNewSummary(e.target.value)} />
              </label>
              <div className="modal-footer full-span">
                <button type="button" className="btn-secondary" onClick={() => setShowAddModal(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn-primary">
                  Lưu vào thư viện
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
