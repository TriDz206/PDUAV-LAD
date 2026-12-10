import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import {
  buildAiderApprovedEditArgs,
  buildReadOnlyCliArgs,
  createBridgeServer,
  isFreeAiderRequest,
  isFreeOpenCodeModel,
  isFreeQwenRequest,
  probeAiderMetadata,
  probeCliProviders,
  probeQwenMetadata,
  resolveSafeWorkspaceDir,
  resolveSafeWorkspaceFile,
} from './agent-bridge.mjs'

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
})

try {
  const { DEFAULT_HARDWARE_CATALOG } = await server.ssrLoadModule(
    '/src/data/hardwareCatalog.ts',
  )
  const erc = await server.ssrLoadModule('/src/engine/erc.ts')
  const breadboard = await server.ssrLoadModule('/src/engine/breadboard.ts')
  const wiring = await server.ssrLoadModule('/src/engine/wiring.ts')
  const planner = await server.ssrLoadModule('/src/engine/circuitPlanner.ts')
  const pinMap = await server.ssrLoadModule('/src/engine/pinMappingEngine.ts')
  const autoWire = await server.ssrLoadModule('/src/engine/autoWiringEngine.ts')
  const codeGen = await server.ssrLoadModule('/src/engine/codeGen.ts')
  const simulation = await server.ssrLoadModule('/src/engine/simulation.ts')
  const iotClient = await server.ssrLoadModule('/src/engine/iotClient.ts')
  const mqttClient = await server.ssrLoadModule('/src/engine/mqttClient.ts')
  const aiOffice = await server.ssrLoadModule('/src/engine/aiOffice/index.ts')

  const catalog = DEFAULT_HARDWARE_CATALOG
  const espPart = {
    id: 1,
    type: 'vietduino_esp32',
    name: 'Vietduino ESP32',
    x: 100,
    y: 100,
    rotation: 0,
    pins: 14,
  }
  const breadboardPart = {
    id: 10,
    type: 'breadboard',
    name: 'Breadboard',
    x: 320,
    y: 80,
    rotation: 0,
    pins: 0,
  }

  const pinEndpoint = (partId, pinId, pinLabel) => ({
    x: 0,
    y: 0,
    partId,
    pinId,
    pinLabel,
  })
  const holeById = (part, id) => {
    const hole = breadboard.getBreadboardHole(part, id)
    assert.ok(hole, `missing hole ${id}`)
    return hole
  }
  const holeEndpoint = (part, id) => {
    const hole = holeById(part, id)
    return {
      x: hole.x,
      y: hole.y,
      partId: part.id,
      holeId: hole.id,
      pinLabel: hole.label,
    }
  }
  const wire = (id, a, b, extra = {}) => ({ id, a, b, ...extra })
  const ruleIds = (issues, ruleId) => issues.filter((issue) => issue.ruleId === ruleId)

  const tests = []
  const test = (name, fn) => tests.push({ name, fn })

  test('1. endpoint partId+pinId resolves from getPinAbsolutePosition', () => {
    const def = catalog.find((item) => item.type === 'vietduino_esp32')
    const pin = def.pins.find((item) => item.id === 'io16')
    const expected = erc.getPinAbsolutePosition(catalog, espPart, pin)
    const actual = wiring.resolveEndpointPosition(
      catalog,
      [espPart],
      pinEndpoint(espPart.id, 'io16', 'D2(16)'),
    )
    assert.equal(actual.x, expected.x)
    assert.equal(actual.y, expected.y)
    assert.equal(actual.anchored, true)
  })

  test('2. wire endpoint follows part movement', () => {
    const endpoint = pinEndpoint(espPart.id, 'io16', 'D2(16)')
    const before = wiring.resolveEndpointPosition(catalog, [espPart], endpoint)
    const moved = { ...espPart, x: espPart.x + 60, y: espPart.y + 25 }
    const after = wiring.resolveEndpointPosition(catalog, [moved], endpoint)
    assert.equal(after.x - before.x, 60)
    assert.equal(after.y - before.y, 25)
  })

  test('3. wire endpoint follows 90-degree rotation', () => {
    const endpoint = pinEndpoint(espPart.id, 'io16', 'D2(16)')
    const before = wiring.resolveEndpointPosition(catalog, [espPart], endpoint)
    const rotated = { ...espPart, rotation: 90 }
    const after = wiring.resolveEndpointPosition(catalog, [rotated], endpoint)
    const def = catalog.find((item) => item.type === 'vietduino_esp32')
    const pin = def.pins.find((item) => item.id === 'io16')
    const expected = erc.getPinAbsolutePosition(catalog, rotated, pin)
    assert.deepEqual(after, { x: expected.x, y: expected.y, anchored: true })
    assert.notDeepEqual({ x: after.x, y: after.y }, { x: before.x, y: before.y })
  })

  test('4. wire endpoint follows catalog size changes', () => {
    const resistor = {
      id: 2,
      type: 'resistor',
      name: 'Resistor',
      x: 40,
      y: 40,
      rotation: 0,
      pins: 2,
    }
    const resizedCatalog = catalog.map((item) =>
      item.type === 'resistor' ? { ...item, width: 220 } : item,
    )
    const endpoint = pinEndpoint(resistor.id, 'p1', 'A')
    const before = wiring.resolveEndpointPosition(catalog, [resistor], endpoint)
    const after = wiring.resolveEndpointPosition(resizedCatalog, [resistor], endpoint)
    const def = resizedCatalog.find((item) => item.type === 'resistor')
    const pin = def.pins.find((item) => item.id === 'p1')
    const expected = erc.getPinAbsolutePosition(resizedCatalog, resistor, pin)
    assert.equal(after.x, expected.x)
    assert.notEqual(after.x, before.x)
  })

  test('5. legacy coordinate-only wire still resolves and displays', () => {
    const legacy = { x: 321, y: 222 }
    const resolved = wiring.resolveEndpointPosition(catalog, [], legacy)
    assert.deepEqual(resolved, { x: 321, y: 222, anchored: false })
    const path = wiring.getWirePath(catalog, [], wire(1, legacy, { x: 401, y: 222 }))
    assert.equal(path.length, 2)
  })

  test('6. legacy BB(col,row) label migrates to stable holeId and group', () => {
    const legacy = {
      x: 0,
      y: 0,
      partId: breadboardPart.id,
      pinLabel: 'BB(3,7)',
    }
    const normalized = wiring.normalizeWireEndpoint(catalog, [breadboardPart], legacy)
    const hole = holeById(breadboardPart, 'hole:col:3:row:7')
    assert.equal(normalized.holeId, 'hole:col:3:row:7')
    assert.equal(normalized.x, hole.x)
    assert.equal(normalized.y, hole.y)
    assert.match(hole.group, /^strip:col:3:bottom$/)
  })

  test('7. orthogonal routing only contains horizontal/vertical segments', () => {
    const path = wiring.buildOrthogonalPath({ x: 0, y: 0 }, { x: 130, y: 70 })
    assert.ok(path.length >= 3)
    for (let index = 1; index < path.length; index += 1) {
      const a = path[index - 1]
      const b = path[index]
      assert.ok(a.x === b.x || a.y === b.y, 'found diagonal segment')
    }
  })

  test('8. orthogonal routing respects a bend waypoint', () => {
    const bend = { x: 50, y: 20 }
    const path = wiring.buildOrthogonalPath({ x: 0, y: 0 }, { x: 100, y: 100 }, [bend])
    assert.ok(path.some((point) => point.x === bend.x && point.y === bend.y))
    for (let index = 1; index < path.length; index += 1) {
      const a = path[index - 1]
      const b = path[index]
      assert.ok(a.x === b.x || a.y === b.y, 'found diagonal segment with bend')
    }
  })

  test('9. same terminal strip column becomes one ERC node', () => {
    const parts = [espPart, breadboardPart]
    const wires = [
      wire(1, pinEndpoint(espPart.id, 'io16', 'D2(16)'), holeEndpoint(breadboardPart, 'hole:col:1:row:1')),
      wire(2, pinEndpoint(espPart.id, 'io17', 'D3(17)'), holeEndpoint(breadboardPart, 'hole:col:1:row:2')),
    ]
    const issues = erc.runCircuitErc(catalog, parts, wires)
    assert.ok(
      ruleIds(issues, 'ERC-010').some((issue) => issue.title.includes('Hai ngõ ra')),
      'expected two GPIOs in one terminal strip to conflict',
    )
  })

  test('10. different terminal columns stay electrically separate', () => {
    const parts = [espPart, breadboardPart]
    const wires = [
      wire(1, pinEndpoint(espPart.id, 'io16', 'D2(16)'), holeEndpoint(breadboardPart, 'hole:col:1:row:1')),
      wire(2, pinEndpoint(espPart.id, 'io17', 'D3(17)'), holeEndpoint(breadboardPart, 'hole:col:2:row:1')),
    ]
    const issues = erc.runCircuitErc(catalog, parts, wires)
    assert.equal(
      ruleIds(issues, 'ERC-010').some((issue) => issue.title.includes('Hai ngõ ra')),
      false,
    )
  })

  test('11. top and bottom halves of one column stay separate', () => {
    const parts = [espPart, breadboardPart]
    const wires = [
      wire(1, pinEndpoint(espPart.id, 'io16', 'D2(16)'), holeEndpoint(breadboardPart, 'hole:col:1:row:1')),
      wire(2, pinEndpoint(espPart.id, 'io17', 'D3(17)'), holeEndpoint(breadboardPart, 'hole:col:1:row:6')),
    ]
    const issues = erc.runCircuitErc(catalog, parts, wires)
    assert.equal(
      ruleIds(issues, 'ERC-010').some((issue) => issue.title.includes('Hai ngõ ra')),
      false,
    )
  })

  test('12. power rail holes share one group per polarity, rails stay separate', () => {
    const parts = [espPart, breadboardPart]
    const sameRailWires = [
      wire(1, pinEndpoint(espPart.id, 'io16', 'D2(16)'), holeEndpoint(breadboardPart, 'hole:rail:top-pos:1')),
      wire(2, pinEndpoint(espPart.id, 'io17', 'D3(17)'), holeEndpoint(breadboardPart, 'hole:rail:top-pos:9')),
    ]
    const sameRailIssues = erc.runCircuitErc(catalog, parts, sameRailWires)
    assert.ok(
      ruleIds(sameRailIssues, 'ERC-010').some((issue) => issue.title.includes('Hai ngõ ra')),
      'expected holes on the same positive rail to share a node',
    )

    const oppositeRailWires = [
      wire(1, pinEndpoint(espPart.id, 'io16', 'D2(16)'), holeEndpoint(breadboardPart, 'hole:rail:top-pos:1')),
      wire(2, pinEndpoint(espPart.id, 'io17', 'D3(17)'), holeEndpoint(breadboardPart, 'hole:rail:top-neg:9')),
    ]
    const oppositeRailIssues = erc.runCircuitErc(catalog, parts, oppositeRailWires)
    assert.equal(
      ruleIds(oppositeRailIssues, 'ERC-010').some((issue) => issue.title.includes('Hai ngõ ra')),
      false,
    )
  })

  test('13. breadboard hole position follows breadboard movement', () => {
    const endpoint = holeEndpoint(breadboardPart, 'hole:col:4:row:9')
    const before = wiring.resolveEndpointPosition(catalog, [breadboardPart], endpoint)
    const moved = { ...breadboardPart, x: breadboardPart.x + 47, y: breadboardPart.y + 31 }
    const after = wiring.resolveEndpointPosition(catalog, [moved], endpoint)
    assert.equal(after.x - before.x, 47)
    assert.equal(after.y - before.y, 31)
    assert.equal(after.hole.id, before.hole.id)
  })

  test('14. ERC-001..010 remain, ERC-011 rail short works, valid breadboard is quiet', () => {
    const duplicateWires = [
      wire(1, pinEndpoint(espPart.id, 'io16', 'D2(16)'), { x: 0, y: 0, partId: 2, pinId: 'p1', pinLabel: 'A' }),
      wire(2, pinEndpoint(espPart.id, 'io16', 'D2(16)'), { x: 0, y: 0, partId: 2, pinId: 'p1', pinLabel: 'A' }),
    ]
    const resistor = {
      id: 2,
      type: 'resistor',
      name: 'Resistor',
      x: 300,
      y: 100,
      rotation: 0,
      pins: 2,
    }
    const duplicateIssues = erc.runCircuitErc(catalog, [espPart, resistor], duplicateWires)
    assert.ok(ruleIds(duplicateIssues, 'ERC-002').length > 0, 'ERC-002 must still run')

    const shortWires = [wire(1, pinEndpoint(espPart.id, '5v', '5V'), pinEndpoint(espPart.id, 'gnd', 'GND'))]
    const shortIssues = erc.runCircuitErc(catalog, [espPart], shortWires)
    assert.ok(ruleIds(shortIssues, 'ERC-009').length > 0, 'ERC-009 must still run')

    const validWires = [
      wire(1, pinEndpoint(espPart.id, 'io16', 'D2(16)'), holeEndpoint(breadboardPart, 'hole:col:2:row:1')),
    ]
    const validIssues = erc.runCircuitErc(catalog, [espPart, breadboardPart], validWires)
    assert.equal(ruleIds(validIssues, 'ERC-011').length, 0, 'valid breadboard must not emit ERC-011')

    const railShortWires = [
      wire(1, holeEndpoint(breadboardPart, 'hole:rail:top-pos:1'), holeEndpoint(breadboardPart, 'hole:rail:top-neg:2')),
    ]
    const railShortIssues = erc.runCircuitErc(catalog, [breadboardPart], railShortWires)
    assert.ok(
      ruleIds(railShortIssues, 'ERC-011').some((issue) => issue.title.includes('Chập rail')),
      'ERC-011 must detect a positive/negative rail short',
    )
  })

  test('15. project normalization keeps colors, pin refs, bends and opens old JSON', () => {
    const oldProject = JSON.parse(
      JSON.stringify({
        parts: [espPart, breadboardPart],
        wires: [
          {
            id: 77,
            a: { x: 0, y: 0, partId: espPart.id, pinId: 'io16', pinLabel: 'D2(16)' },
            b: { x: 0, y: 0, partId: breadboardPart.id, pinLabel: 'BB(5,5)' },
          },
          {
            id: 78,
            color: '#ff0000',
            a: { x: 10, y: 10 },
            b: { x: 90, y: 30 },
            bends: [{ x: 50, y: 10 }],
          },
        ],
      }),
    )
    const normalized = wiring.normalizeProjectWires(
      catalog,
      oldProject.parts,
      oldProject.wires,
    )
    assert.equal(normalized.length, 2)
    assert.equal(normalized[0].color, wiring.DEFAULT_WIRE_COLOR)
    assert.equal(normalized[0].a.pinId, 'io16')
    assert.equal(normalized[0].b.holeId, 'hole:col:5:row:5')
    assert.equal(normalized[1].color, '#ff0000')
    assert.deepEqual(normalized[1].bends, [{ x: 50, y: 10 }])
    assert.deepEqual(JSON.parse(JSON.stringify(normalized)).length, 2)
  })

  /* ========================================================================
     Phase 1 Tests · Circuit Planner, Pin Mapping, Automatic Wiring & ERC
     ======================================================================== */

  test('16. Phase 1 benchmark: ESP32 + BH1750 plans, maps I2C/3.3V/ADDR and passes ERC', () => {
    const res = autoWire.autoDesignCircuitFromRequest(
      'Thiết kế mạch ESP32 đọc cảm biến ánh sáng BH1750',
      catalog,
    )
    assert.equal(res.mapping.valid, true)
    assert.equal(res.mapping.conflicts.length, 0)
    assert.deepEqual(
      res.wiring.parts.map((p) => p.type).sort(),
      ['bh1750', 'vietduino_esp32'],
    )
    assert.equal(res.wiring.wires.length, 5)
    assert.equal(res.wiring.ercSummary.errors, 0)
    assert.equal(res.wiring.ercSummary.warnings, 0)
    assert.equal(res.wiring.ercSummary.passed, true)
    for (const w of res.wiring.wires) {
      assert.equal(wiring.isEndpointAnchored(catalog, res.wiring.parts, w.a), true)
      assert.equal(wiring.isEndpointAnchored(catalog, res.wiring.parts, w.b), true)
    }
    assert.ok(res.wiring.parts.every((p) => p.pos3d && Number.isFinite(p.pos3d.x)))
  })

  test('17. Phase 1 benchmark: ESP32 + LCD I2C maps 5V/GND/SDA/SCL and passes ERC', () => {
    const res = autoWire.autoDesignCircuitFromRequest(
      'Tạo mạch ESP32 hiển thị màn hình LCD I2C',
      catalog,
    )
    assert.equal(res.mapping.valid, true)
    assert.deepEqual(
      res.wiring.parts.map((p) => p.type).sort(),
      ['lcd2004_i2c', 'vietduino_esp32'],
    )
    assert.equal(res.wiring.wires.length, 4)
    assert.ok(res.mapping.assignments.some((a) => a.netName === 'NET_5V' && a.toPinId === 'vcc'))
    assert.ok(res.mapping.assignments.some((a) => a.netName === 'NET_I2C_SDA' && a.fromPinId === 'sda'))
    assert.ok(res.mapping.assignments.some((a) => a.netName === 'NET_I2C_SCL' && a.fromPinId === 'scl'))
    assert.equal(res.wiring.ercSummary.errors, 0)
    assert.equal(res.wiring.ercSummary.warnings, 0)
    assert.equal(res.wiring.ercSummary.passed, true)
  })

  test('18. Phase 1 benchmark: ESP32 + LED and resistor wires in series and passes ERC-008', () => {
    const res = autoWire.autoDesignCircuitFromRequest(
      'Thiết kế mạch ESP32 điều khiển LED và điện trở hạn dòng',
      catalog,
    )
    assert.equal(res.mapping.valid, true)
    assert.deepEqual(
      res.wiring.parts.map((p) => p.type).sort(),
      ['led', 'resistor', 'vietduino_esp32'],
    )
    assert.equal(res.wiring.wires.length, 3)
    const gpioAssign = res.mapping.assignments.find((a) => a.signalKind === 'GPIO_OUT')
    assert.ok(gpioAssign, 'expected GPIO_OUT assignment')
    assert.ok(gpioAssign.fromGpio !== 34 && gpioAssign.fromGpio !== 35, 'LED GPIO must not be input-only')
    assert.equal(res.wiring.ercSummary.errors, 0)
    assert.equal(res.wiring.ercSummary.warnings, 0)
    assert.equal(ruleIds(res.wiring.ercIssues, 'ERC-008').length, 0)
  })

  test('19. Phase 1 benchmark: ESP32 + DHT22 maps 3.3V/GND/bidir GPIO (not IO34/35) and passes ERC', () => {
    const res = autoWire.autoDesignCircuitFromRequest(
      'Mạch ESP32 đọc cảm biến nhiệt độ độ ẩm DHT22',
      catalog,
    )
    assert.equal(res.mapping.valid, true)
    assert.deepEqual(
      res.wiring.parts.map((p) => p.type).sort(),
      ['dht22', 'vietduino_esp32'],
    )
    assert.equal(res.wiring.wires.length, 3)
    const dataAssign = res.mapping.assignments.find((a) => a.toPinId === 'data')
    assert.ok(dataAssign, 'expected DATA pin mapping for DHT22')
    assert.ok(
      dataAssign.fromGpio !== undefined &&
        ![6, 7, 8, 9, 10, 11, 34, 35, 36, 39].includes(dataAssign.fromGpio),
      `DHT22 DATA must map to safe bidirectional GPIO, got ${dataAssign.fromGpio}`,
    )
    assert.equal(res.wiring.ercSummary.errors, 0)
    assert.equal(res.wiring.ercSummary.warnings, 0)
    assert.equal(res.wiring.ercSummary.passed, true)
  })

  test('20. Multi-device I2C sharing + dual BH1750 distinct addresses + DHT22 + LED', () => {
    const res = autoWire.autoDesignCircuitFromRequest(
      'Mạch ESP32 kết nối 2 cảm biến BH1750, LCD I2C, DHT22 và LED có điện trở',
      catalog,
    )
    assert.equal(res.mapping.valid, true)
    assert.equal(res.mapping.conflicts.length, 0)
    const addrAssigns = res.mapping.assignments.filter((a) => a.signalKind === 'I2C_ADDR')
    assert.equal(addrAssigns.length, 2)
    assert.notEqual(addrAssigns[0].fromPinId, addrAssigns[1].fromPinId, 'dual BH1750 must tie ADDR to different rails (GND vs 3V3)')
    const gpioOwners = new Set(res.mapping.gpioUsage.map((g) => g.pinId))
    assert.equal(gpioOwners.size, res.mapping.gpioUsage.length, 'each GPIO must have a single owner')
    assert.equal(res.wiring.ercSummary.errors, 0)
    assert.equal(res.wiring.ercSummary.warnings, 0)
  })

  test('21. Pin Mapping Engine blocks 5V-to-ESP32-GPIO mismatch and reports unknown components honestly', () => {
    const espDef = catalog.find((c) => c.type === 'vietduino_esp32')
    const lcdDef = catalog.find((c) => c.type === 'lcd2004_i2c')
    const espGpio = espDef.pins.find((p) => p.id === 'io16')
    const lcd5v = lcdDef.pins.find((p) => p.id === 'vcc')
    const vCheck = pinMap.checkPinVoltageCompatibility(espGpio, lcd5v, espDef.type, lcdDef.type)
    assert.equal(vCheck.compatible, false)

    const unknownPlan = planner.planCircuitFromRequest('Mạch ESP32 + OLED SSD1306 + BMP280', catalog)
    assert.ok(unknownPlan.unresolvedItems.length >= 2, 'must report unsupported components without hallucinating')
    assert.equal(unknownPlan.components.length, 1, 'only ESP32 from catalog should be selected')

    const busReport = pinMap.inspectControllerBuses(espDef, [])
    assert.equal(busReport.i2c.available, true)
    assert.equal(busReport.spi.available, true)
    assert.equal(busReport.uart.available, true)
  })

  test('22. Automatic Wiring Engine prevents duplicates, builds nets, and supports wire deletion', () => {
    const res = autoWire.autoDesignCircuitFromRequest('Mạch ESP32 + DHT22', catalog)
    assert.ok(res.wiring.nets.length >= 3, 'expected 3V3, GND, and DATA nets')
    for (const w of res.wiring.wires) {
      const path = wiring.getWirePath(catalog, res.wiring.parts, w)
      assert.ok(path.length >= 2)
    }

    // Xóa dây VCC của DHT22 phải được ERC phát hiện thiếu nguồn / chân bắt buộc
    const withoutVcc = res.wiring.wires.filter((w) => w.b.pinId !== 'vcc' && w.a.pinId !== 'vcc')
    assert.equal(withoutVcc.length, res.wiring.wires.length - 1)
    const ercAfterDelete = erc.runCircuitErc(catalog, res.wiring.parts, withoutVcc)
    assert.ok(
      ercAfterDelete.some((i) => i.ruleId === 'ERC-003' || i.ruleId === 'ERC-004'),
      'deleting DHT22 VCC wire must trigger ERC-003/ERC-004',
    )
  })

  test('23. ERC detects reverse LED polarity, voltage mismatch, GPIO conflict, short, and missing supply', () => {
    const ledPart = { id: 2, type: 'led', name: 'LED', x: 320, y: 120, rotation: 0, pins: 2 }
    const bhPart = { id: 3, type: 'bh1750', name: 'BH1750', x: 320, y: 260, rotation: 0, pins: 5 }

    // Ngược cực LED: Anode -> GND, Cathode -> 3V3
    const revIssues = erc.runCircuitErc(catalog, [espPart, ledPart], [
      wire(1, pinEndpoint(espPart.id, 'gnd', 'GND'), pinEndpoint(ledPart.id, 'anode', 'A(+)')),
      wire(2, pinEndpoint(espPart.id, '3v3', '3V3'), pinEndpoint(ledPart.id, 'cathode', 'K(-)')),
    ])
    assert.ok(ruleIds(revIssues, 'ERC-008').some((i) => i.severity === 'error'))

    // Sai điện áp: 5V vào GPIO ESP32
    const voltIssues = erc.runCircuitErc(catalog, [espPart], [
      wire(1, pinEndpoint(espPart.id, '5v', '5V'), pinEndpoint(espPart.id, 'io16', 'D2(16)')),
    ])
    assert.ok(ruleIds(voltIssues, 'ERC-009').some((i) => i.severity === 'error'))

    // Thiếu nguồn cấp trên BH1750 (chỉ nối GND, không nối VCC)
    const noPwrIssues = erc.runCircuitErc(catalog, [espPart, bhPart], [
      wire(1, pinEndpoint(espPart.id, 'gnd', 'GND'), pinEndpoint(bhPart.id, 'gnd', 'GND')),
    ])
    assert.ok(
      ruleIds(noPwrIssues, 'ERC-004').length > 0 || ruleIds(noPwrIssues, 'ERC-003').length > 0,
    )
  })

  test('24. CodeGen syncs with Auto-Wired DHT22 + BH1750 circuits with zero code errors', () => {
    const sim = simulation.createInitialSimState()
    for (const req of [
      'Mạch ESP32 + BH1750',
      'Mạch ESP32 + LCD I2C',
      'Mạch ESP32 + LED và điện trở',
      'Mạch ESP32 + DHT22',
    ]) {
      const res = autoWire.autoDesignCircuitFromRequest(req, catalog)
      const code = codeGen.generateCodeFromCircuit(res.wiring.parts, res.wiring.wires, sim)
      const diags = codeGen.validateEsp32Code(code)
      assert.equal(
        diags.filter((d) => d.severity === 'error').length,
        0,
        `expected 0 code validation errors for "${req}"`,
      )
    }
  })

  /* ========================================================================
     Phase 1A + 1B Tests · AI Office Core & Read-Only Local Runtime Bridge
     ======================================================================== */

  test('25. AgentRegistry separates local_engine vs external_cli and never fakes online status', () => {
    const registry = new aiOffice.AgentRegistry()
    const all = registry.list()
    const localWorkers = all.filter((a) => a.kind === 'local_engine')
    const cliAgents = all.filter((a) => a.kind === 'external_cli')

    assert.equal(localWorkers.length, 3)
    assert.equal(cliAgents.length, 6)
    assert.equal(cliAgents.filter((a) => a.provider === 'opencode').length, 1)
    assert.equal(cliAgents.filter((a) => a.provider === 'qwen').length, 1)
    assert.equal(cliAgents.filter((a) => a.provider === 'aider').length, 1)
    assert.ok(localWorkers.every((a) => a.status === 'idle'))
    assert.ok(cliAgents.every((a) => a.status === 'disconnected'))
    assert.equal(registry.listReadyFor('analysis.read_only').length, 0)

    registry.pause('worker-erc-auditor')
    assert.equal(registry.get('worker-erc-auditor').status, 'paused')
    assert.equal(registry.listReadyFor('circuit.erc').length, 0)
    registry.resume('worker-erc-auditor')
    assert.equal(registry.get('worker-erc-auditor').status, 'idle')

    registry.syncRuntimeHealth({
      adapterId: aiOffice.LOCAL_BRIDGE_ADAPTER_ID,
      kind: 'external_cli',
      healthy: true,
      reachable: true,
      mode: 'read_only',
      checkedAt: new Date().toISOString(),
      agents: [
        {
          id: 'cli-claude',
          provider: 'claude',
          binaryFound: true,
          binaryPath: '/usr/local/bin/claude',
          version: '2.1.333',
          status: 'idle',
          authStatus: 'unverified_until_run',
          readOnlyEnforced: true,
        },
        {
          id: 'cli-gemini',
          provider: 'gemini',
          binaryFound: false,
          status: 'unavailable',
          authStatus: 'unavailable',
          readOnlyEnforced: true,
        },
      ],
    })
    assert.equal(registry.get('cli-claude').status, 'idle')
    assert.equal(registry.get('cli-gemini').status, 'unavailable')
    assert.equal(registry.get('cli-agy').status, 'unavailable')
  })

  test('26. ApprovalGate enforces workspace path confinement and explicit approval decisions', () => {
    const gate = new aiOffice.ApprovalGate()
    assert.equal(aiOffice.validateWorkspaceRelativePath('../outside.txt').valid, false)
    assert.equal(aiOffice.validateWorkspaceRelativePath('/etc/passwd').valid, false)
    assert.equal(aiOffice.validateWorkspaceRelativePath('.git/config').valid, false)
    assert.equal(aiOffice.validateWorkspaceRelativePath('.env.local').valid, false)
    assert.equal(aiOffice.validateWorkspaceRelativePath('src/engine/demo.ts').valid, true)

    const invalidReq = gate.requestApproval({
      taskId: 't_bad',
      action: 'file_write',
      summary: 'Bad path',
      targetPaths: ['../../etc/hosts'],
    })
    assert.equal(invalidReq.ok, false)

    const validReq = gate.requestApproval({
      taskId: 't_ok',
      action: 'file_write',
      summary: 'Write generated firmware',
      targetPaths: ['src/engine/generated.ino'],
    })
    assert.equal(validReq.ok, true)
    assert.equal(gate.isApproved(validReq.request.id), false)

    const approved = gate.approve(validReq.request.id, 'user-tri')
    assert.equal(approved.status, 'approved')
    assert.equal(gate.isApproved(validReq.request.id), true)
  })

  test('27. TaskOrchestrator runs real LocalEngineeringAdapter DAG (AutoWire -> ERC -> CodeGen)', async () => {
    const sim = simulation.createInitialSimState()
    const orchestrator = new aiOffice.TaskOrchestrator({
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })

    const designTask = orchestrator.submitTask({
      id: 't_design',
      title: 'Tự động thiết kế ESP32 + BH1750',
      capability: 'circuit.autowire',
      priority: 'high',
      payload: { request: 'Mạch ESP32 + BH1750', catalog },
    })

    const completedDesign = await orchestrator.waitForTask(designTask.id)
    assert.equal(completedDesign.status, 'completed')
    assert.equal(completedDesign.output.source, 'LOCAL_ENGINE')
    assert.equal(completedDesign.output.readOnlyEnforced, true)

    const { parts, wires } = completedDesign.output.data.wiring
    const ercTask = orchestrator.submitTask({
      id: 't_erc',
      title: 'Kiểm tra ERC',
      capability: 'circuit.erc',
      dependsOn: ['t_design'],
      payload: { catalog, parts, wires },
    })
    const codeTask = orchestrator.submitTask({
      id: 't_code',
      title: 'Sinh firmware ESP32',
      capability: 'firmware.codegen',
      dependsOn: ['t_erc'],
      payload: { parts, wires, sim },
    })

    const completedErc = await orchestrator.waitForTask(ercTask.id)
    const completedCode = await orchestrator.waitForTask(codeTask.id)
    assert.equal(completedErc.status, 'completed')
    assert.equal(completedErc.output.data.errors, 0)
    assert.equal(completedCode.status, 'completed')
    assert.equal(completedCode.output.data.diagnostics.filter((d) => d.severity === 'error').length, 0)
  })

  test('28. TaskOrchestrator blocks write tasks at ApprovalGate until explicitly approved or rejected', async () => {
    const orchestrator = new aiOffice.TaskOrchestrator({
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })

    const tReject = orchestrator.submitTask({
      id: 't_write_reject',
      title: 'Áp dụng sơ đồ vào workspace',
      capability: 'circuit.plan',
      requiresWriteApproval: true,
      approvalAction: 'file_write',
      targetPaths: ['src/engine/out.json'],
      payload: { request: 'Mạch ESP32 + DHT22', catalog },
    })
    assert.equal(tReject.status, 'awaiting_approval')
    assert.equal(orchestrator.approvalGate.listPending().length, 1)

    orchestrator.rejectTask(tReject.id, 'user-tri', 'Chưa cho ghi')
    assert.equal(orchestrator.getTask(tReject.id).status, 'cancelled')

    const tApprove = orchestrator.submitTask({
      id: 't_write_approve',
      title: 'Phân tích và đề xuất áp dụng',
      capability: 'circuit.plan',
      requiresWriteApproval: true,
      approvalAction: 'circuit_apply',
      targetPaths: ['src/engine/out.json'],
      payload: { request: 'Mạch ESP32 + DHT22', catalog },
    })
    assert.equal(tApprove.status, 'awaiting_approval')
    orchestrator.approveTask(tApprove.id, 'user-tri')
    const done = await orchestrator.waitForTask(tApprove.id)
    assert.equal(done.status, 'completed')
    assert.equal(done.approvalStatus, 'approved')
  })

  test('29. External CLI requires userInitiated=true, loopback URL, and stays blocked when Bridge offline', async () => {
    assert.throws(
      () => new aiOffice.LocalBridgeHttpAdapter({ baseUrl: 'http://192.168.1.10:8787' }),
      /loopback/,
    )

    const offlineAdapter = new aiOffice.LocalBridgeHttpAdapter({
      baseUrl: 'http://127.0.0.1:1',
      token: 'unused-token',
      healthTimeoutMs: 300,
    })
    const orchestrator = new aiOffice.TaskOrchestrator({
      adapters: [new aiOffice.LocalEngineeringAdapter(), offlineAdapter],
    })

    assert.throws(
      () =>
        orchestrator.submitTask({
          title: 'Auto-run CLI without user confirmation',
          capability: 'analysis.read_only',
          preferredAgentId: 'cli-claude',
          userInitiated: false,
          payload: { prompt: 'Phân tích mạch' },
        }),
      /userInitiated=true/,
    )

    const healths = await orchestrator.refreshRuntimeHealth()
    const bridgeHealth = healths.find((h) => h.adapterId === aiOffice.LOCAL_BRIDGE_ADAPTER_ID)
    assert.equal(bridgeHealth.healthy, false)
    assert.equal(bridgeHealth.reachable, false)
    assert.equal(orchestrator.registry.get('cli-claude').status, 'disconnected')

    const blockedTask = orchestrator.submitTask({
      id: 't_cli_offline',
      title: 'Phân tích mạch bằng Claude CLI',
      capability: 'analysis.read_only',
      preferredAgentId: 'cli-claude',
      userInitiated: true,
      payload: { prompt: 'Đọc kiến trúc PDUAV-LAB' },
    })
    const state = await orchestrator.waitForTask(blockedTask.id)
    assert.equal(state.status, 'blocked')
    assert.equal(state.output, undefined)
  })

  test('30. Local Runtime Bridge enforces 127.0.0.1, token auth, CORS, READ-ONLY, and workspace confinement', async () => {
    assert.throws(
      () => createBridgeServer({ host: '0.0.0.0', token: 'secret' }),
      /127\.0\.0\.1/,
    )
    assert.throws(
      () => resolveSafeWorkspaceDir(process.cwd(), '../../etc'),
      /vượt ra ngoài workspace/,
    )

    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token: 'pduav-test-token-32bytes-secret',
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      // 1) Không có token -> 401
      const noAuth = await fetch(`${baseUrl}/health`)
      assert.equal(noAuth.status, 401)

      // 2) Origin ngoài allowlist -> 403
      const badOrigin = await fetch(`${baseUrl}/health`, {
        headers: {
          Origin: 'https://evil.example',
          'X-PDUAV-Bridge-Token': bridge.token,
        },
      })
      assert.equal(badOrigin.status, 403)

      // 3) Token đúng + Origin hợp lệ -> 200 & mode read_only + probe thật
      const okHealth = await fetch(`${baseUrl}/health`, {
        headers: {
          Origin: 'http://127.0.0.1:5173',
          'X-PDUAV-Bridge-Token': bridge.token,
        },
      })
      assert.equal(okHealth.status, 200)
      const healthJson = await okHealth.json()
      assert.equal(healthJson.ok, true)
      assert.equal(healthJson.mode, 'read_only')
      assert.equal(healthJson.agents.length, 6)

      // 4) Chặn ghi file -> 403 READ_ONLY_ENFORCED
      const writeAttempt = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': bridge.token,
        },
        body: JSON.stringify({
          provider: 'claude',
          prompt: 'Sửa file',
          userInitiated: true,
          writeRequested: true,
        }),
      })
      assert.equal(writeAttempt.status, 403)

      // 5) Chặn không có userInitiated -> 403
      const autoAttempt = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': bridge.token,
        },
        body: JSON.stringify({
          provider: 'claude',
          prompt: 'Phân tích',
          userInitiated: false,
        }),
      })
      assert.equal(autoAttempt.status, 403)

      // 6) Chặn provider ngoài allowlist -> 400
      const badProvider = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': bridge.token,
        },
        body: JSON.stringify({
          provider: 'bash',
          prompt: 'ls',
          userInitiated: true,
        }),
      })
      assert.equal(badProvider.status, 400)

      // 7) Chặn thoát workspace qua workingSubdir -> 403
      const escapeAttempt = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': bridge.token,
        },
        body: JSON.stringify({
          provider: 'claude',
          prompt: 'Đọc',
          userInitiated: true,
          workingSubdir: '../../etc',
        }),
      })
      assert.equal(escapeAttempt.status, 403)
    } finally {
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  test('31. Bridge CLI argument builder enforces verified read-only flags for claude, gemini, agy', () => {
    const claudeArgs = buildReadOnlyCliArgs('claude', 'Kiểm tra ERC')
    assert.ok(claudeArgs.includes('--restricted'))
    assert.ok(claudeArgs.includes('--permission-mode'))
    assert.ok(claudeArgs.includes('plan'))
    assert.ok(claudeArgs.includes('--disallowedTools'))

    const geminiArgs = buildReadOnlyCliArgs('gemini', 'Kiểm tra ERC')
    assert.ok(geminiArgs.includes('--approval-mode'))
    assert.ok(geminiArgs.includes('plan'))

    const agyArgs = buildReadOnlyCliArgs('agy', 'Kiểm tra ERC')
    assert.ok(agyArgs.includes('--print'))
    assert.ok(agyArgs.includes('--mode'))
    assert.ok(agyArgs.includes('plan'))
    assert.ok(agyArgs.includes('--sandbox'))
  })

  test('32. End-to-end Bridge + HttpAdapter real child process SSE stream, concurrency cap & cancellation', async () => {
    const testToken = 'pduav-e2e-bridge-token'
    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token: testToken,
      maxConcurrent: 1,
      probeFn: () => [
        {
          id: 'cli-claude',
          provider: 'claude',
          binaryFound: true,
          binaryPath: process.execPath,
          version: process.version,
          status: 'idle',
          authStatus: 'unverified_until_run',
          readOnlyEnforced: true,
        },
      ],
      // Dùng chính Node.js child_process thật để kiểm thử stream SSE, concurrency và SIGTERM cancel
      spawnImpl: (_bin, args, opts) => {
        const promptArg = args.find((a) => typeof a === 'string' && a.includes('SLEEP_LONG'))
        if (promptArg) {
          return spawn(process.execPath, ['-e', 'console.log("STARTED"); setTimeout(() => {}, 30000)'], opts)
        }
        return spawn(process.execPath, ['-e', 'console.log("REAL_BRIDGE_OK")'], opts)
      },
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const httpAdapter = new aiOffice.LocalBridgeHttpAdapter({ baseUrl, token: testToken })
      const orchestrator = new aiOffice.TaskOrchestrator({
        adapters: [httpAdapter],
      })

      const healths = await orchestrator.refreshRuntimeHealth()
      assert.equal(healths[0].healthy, true)
      assert.equal(orchestrator.registry.get('cli-claude').status, 'idle')

      // 1) Thực thi thành công & nhận stdout qua SSE thật
      const okTask = orchestrator.submitTask({
        id: 't_bridge_ok',
        title: 'Phân tích đọc thật qua Bridge',
        capability: 'analysis.read_only',
        preferredAgentId: 'cli-claude',
        userInitiated: true,
        payload: { prompt: 'ECHO_TEST', workingSubdir: 'src' },
      })
      const doneOk = await orchestrator.waitForTask(okTask.id)
      assert.equal(doneOk.status, 'completed')
      assert.equal(doneOk.output.source, 'EXTERNAL_CLI')
      assert.match(doneOk.output.stdout, /REAL_BRIDGE_OK/)
      assert.equal(doneOk.output.readOnlyEnforced, true)

      // 2) Chạy tiến trình dài → kiểm tra giới hạn maxConcurrent=1 (429) → hủy an toàn
      const longTask = orchestrator.submitTask({
        id: 't_bridge_cancel',
        title: 'Tiến trình dài cần hủy an toàn',
        capability: 'analysis.read_only',
        preferredAgentId: 'cli-claude',
        userInitiated: true,
        payload: { prompt: 'SLEEP_LONG' },
      })
      await new Promise((resolve) => setTimeout(resolve, 120))

      const overflowRes = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': testToken,
        },
        body: JSON.stringify({
          provider: 'claude',
          prompt: 'OVERFLOW',
          userInitiated: true,
        }),
      })
      assert.equal(overflowRes.status, 429)

      const cancelled = await orchestrator.cancelTask(longTask.id)
      assert.equal(cancelled, true)
      const doneCancel = await orchestrator.waitForTask(longTask.id)
      assert.equal(doneCancel.status, 'cancelled')
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  /* ========================================================================
     Phase 2 Tests · AI Office 3D Role Mapping & Real State Synchronization
     ======================================================================== */

  test('33. AI Office defines all 8 engineering roles and separates LOCAL_ENGINE, EXTERNAL_CLI, UNBOUND', () => {
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({
      registry,
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })
    const snapshots = aiOffice.computeOfficeWorkstationStates(registry, orchestrator)
    assert.equal(snapshots.length, 11)

    const titles = snapshots.map((s) => s.role.title)
    for (const required of [
      'Manager',
      'Architect',
      'OpenCode Engineer',
      'Qwen Code',
      'Aider CLI',
      'Developer',
      'Electronics Engineer',
      '3D Engineer',
      'Simulation Engineer',
      'Tester',
      'Reviewer',
    ]) {
      assert.ok(titles.includes(required), `missing required AI Office role: ${required}`)
    }

    const byId = new Map(snapshots.map((s) => [s.role.roleId, s]))
    // LOCAL_ENGINE roles ready
    assert.equal(byId.get('electronics').runtimeTag, 'LOCAL_ENGINE')
    assert.equal(byId.get('electronics').visualStatus, 'idle')
    assert.equal(byId.get('developer').runtimeTag, 'LOCAL_ENGINE')
    assert.equal(byId.get('tester').runtimeTag, 'LOCAL_ENGINE')

    // EXTERNAL_CLI roles must be disconnected when bridge offline (never falsely online!)
    assert.equal(byId.get('manager').runtimeTag, 'EXTERNAL_CLI')
    assert.equal(byId.get('manager').visualStatus, 'disconnected')
    assert.equal(byId.get('architect').visualStatus, 'disconnected')
    assert.equal(byId.get('reviewer').visualStatus, 'disconnected')

    // Unbound roles honestly unavailable
    assert.equal(byId.get('engineer_3d').runtimeTag, 'UNBOUND')
    assert.equal(byId.get('engineer_3d').visualStatus, 'unavailable')
    assert.equal(byId.get('simulation').runtimeTag, 'UNBOUND')
    assert.equal(byId.get('simulation').visualStatus, 'unavailable')
  })

  test('34. AI Office workstation states update honestly from real TaskOrchestrator execution & errors', async () => {
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({
      registry,
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })

    // 1) Successful Auto-Wire on Electronics Engineer -> completed + real metric count = 1
    const okTask = orchestrator.submitTask({
      id: 'p2_ok',
      title: 'ESP32 + DHT22',
      capability: 'circuit.autowire',
      preferredAgentId: 'worker-circuit-planner',
      payload: { request: 'Mạch ESP32 + DHT22', catalog },
    })
    await orchestrator.waitForTask(okTask.id)

    let byId = new Map(
      aiOffice.computeOfficeWorkstationStates(registry, orchestrator).map((s) => [s.role.roleId, s]),
    )
    assert.equal(byId.get('electronics').visualStatus, 'completed')
    assert.equal(byId.get('electronics').metrics.completedTasks, 1)
    assert.equal(byId.get('electronics').recentTasks[0].id, 'p2_ok')

    // 2) Failing task on Tester (missing required catalog payload) -> failed + lastError
    const badTask = orchestrator.submitTask({
      id: 'p2_fail',
      title: 'ERC với payload thiếu',
      capability: 'circuit.erc',
      preferredAgentId: 'worker-erc-auditor',
      payload: {},
    })
    await orchestrator.waitForTask(badTask.id)

    byId = new Map(
      aiOffice.computeOfficeWorkstationStates(registry, orchestrator).map((s) => [s.role.roleId, s]),
    )
    assert.equal(byId.get('tester').visualStatus, 'failed')
    assert.equal(byId.get('tester').metrics.failedTasks, 1)
    assert.ok(byId.get('tester').lastError)

    // 3) Pause Developer -> paused
    orchestrator.pauseAgent('worker-esp32-codegen')
    byId = new Map(
      aiOffice.computeOfficeWorkstationStates(registry, orchestrator).map((s) => [s.role.roleId, s]),
    )
    assert.equal(byId.get('developer').visualStatus, 'paused')
  })

  test('35. AI Office reflects blocked status for approval-gated tasks and Bridge online/offline transitions', () => {
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({
      registry,
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })

    // Task chờ phê duyệt trên Electronics Engineer -> visualStatus = blocked
    orchestrator.submitTask({
      id: 'p2_approval',
      title: 'Đề xuất áp dụng mạch',
      capability: 'circuit.plan',
      preferredAgentId: 'worker-circuit-planner',
      requiresWriteApproval: true,
      approvalAction: 'circuit_apply',
      targetPaths: ['src/workspace/circuit.json'],
      payload: { request: 'Mạch ESP32 + BH1750', catalog },
    })

    let byId = new Map(
      aiOffice.computeOfficeWorkstationStates(registry, orchestrator).map((s) => [s.role.roleId, s]),
    )
    assert.equal(byId.get('electronics').visualStatus, 'blocked')
    assert.equal(byId.get('electronics').blockedTasks.length, 1)

    // Khi Bridge trả health thật với claude binaryFound=true -> Architect sang idle
    registry.syncRuntimeHealth({
      adapterId: aiOffice.LOCAL_BRIDGE_ADAPTER_ID,
      kind: 'external_cli',
      healthy: true,
      reachable: true,
      mode: 'read_only',
      checkedAt: new Date().toISOString(),
      agents: [
        {
          id: 'cli-claude',
          provider: 'claude',
          binaryFound: true,
          binaryPath: '/home/tri/.local/bin/claude',
          version: '2.1.333',
          status: 'idle',
          authStatus: 'unverified_until_run',
          readOnlyEnforced: true,
        },
      ],
    })
    byId = new Map(
      aiOffice.computeOfficeWorkstationStates(registry, orchestrator).map((s) => [s.role.roleId, s]),
    )
    assert.equal(byId.get('architect').visualStatus, 'idle')
    assert.equal(byId.get('manager').visualStatus, 'unavailable')

    // Khi Bridge ngắt kết nối -> tất cả EXTERNAL_CLI lập tức quay về disconnected
    registry.syncRuntimeHealth({
      adapterId: aiOffice.LOCAL_BRIDGE_ADAPTER_ID,
      kind: 'external_cli',
      healthy: false,
      reachable: false,
      mode: 'read_only',
      checkedAt: new Date().toISOString(),
      agents: [],
      error: 'Bridge offline',
    })
    byId = new Map(
      aiOffice.computeOfficeWorkstationStates(registry, orchestrator).map((s) => [s.role.roleId, s]),
    )
    assert.equal(byId.get('architect').visualStatus, 'disconnected')
    assert.equal(byId.get('manager').visualStatus, 'disconnected')
    assert.equal(byId.get('reviewer').visualStatus, 'disconnected')
  })

  /* ========================================================================
     Phase 3 Tests · Autonomous AI Engineering Team, Artifacts & Reliability
     ======================================================================== */

  test('36. Phase 3 9-stage workflow runs real artifact handoff and pauses at both Approval gates', async () => {
    const sim = simulation.createInitialSimState()
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({
      registry,
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })
    const wfManager = new aiOffice.EngineeringWorkflowManager({ registry, orchestrator })

    const created = wfManager.createWorkflow({
      request: 'Thiết kế mạch ESP32 đọc BH1750 và hiển thị LCD I2C',
      scope: 'local_electronics',
      catalog,
      currentParts: [],
      currentWires: [],
      sim,
    })
    assert.equal(created.stages.length, 9)

    // Chạy tới Stage 5 (Approval)
    const atApproval = await wfManager.startWorkflow(created.id)
    assert.equal(atApproval.status, 'awaiting_approval')
    assert.equal(atApproval.stages.find((s) => s.stageId === 'requirement_analysis').status, 'completed')
    assert.equal(atApproval.stages.find((s) => s.stageId === 'architecture').status, 'skipped_cli_offline')
    assert.equal(atApproval.stages.find((s) => s.stageId === 'task_planning').status, 'completed')
    assert.equal(atApproval.stages.find((s) => s.stageId === 'implementation_proposal').status, 'completed')
    assert.equal(atApproval.stages.find((s) => s.stageId === 'approval').status, 'awaiting_approval')
    assert.equal(atApproval.stages.find((s) => s.stageId === 'implementation').status, 'pending')
    assert.ok(atApproval.patchProposals.length >= 1)
    assert.ok(atApproval.patchProposals.every((p) => p.approved === false))

    // Phê duyệt Stage 5 -> chạy Stage 6 (Implementation nhận artifact Stage 4) -> Stage 7 (Testing ERC) -> dừng Stage 9
    const atIntegration = await wfManager.approveGate(created.id, 'approval', 'user-tri')
    assert.equal(atIntegration.status, 'awaiting_approval')
    assert.equal(atIntegration.stages.find((s) => s.stageId === 'implementation').status, 'completed')
    assert.equal(atIntegration.stages.find((s) => s.stageId === 'testing').status, 'completed')
    assert.equal(atIntegration.stages.find((s) => s.stageId === 'review').status, 'skipped_cli_offline')
    assert.equal(atIntegration.stages.find((s) => s.stageId === 'integration_approval').status, 'awaiting_approval')

    const testReport = atIntegration.artifacts.find((a) => a.kind === 'test_report')
    assert.ok(testReport, 'expected real test_report artifact from Tester')
    assert.equal(testReport.data.errors, 0)
    assert.equal(testReport.data.codeErrors, 0)

    // Phê duyệt Stage 9 -> completed & PatchProposals được đánh dấu approved
    const finished = await wfManager.approveGate(created.id, 'integration_approval', 'user-tri')
    assert.equal(finished.status, 'completed')
    assert.ok(finished.patchProposals.length >= 2)
    assert.ok(finished.patchProposals.every((p) => p.approved === true && p.approvedBy === 'user-tri'))
  })

  test('37. Rejecting Approval gate cancels downstream Implementation & keeps patches unapproved', async () => {
    const sim = simulation.createInitialSimState()
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({
      registry,
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })
    const wfManager = new aiOffice.EngineeringWorkflowManager({ registry, orchestrator })

    const wf = wfManager.createWorkflow({
      request: 'Mạch ESP32 + DHT22',
      scope: 'local_electronics',
      catalog,
      currentParts: [],
      currentWires: [],
      sim,
    })
    await wfManager.startWorkflow(wf.id)
    const rejected = wfManager.rejectGate(wf.id, 'approval', 'user-tri', 'Chưa đúng yêu cầu')
    assert.equal(rejected.status, 'cancelled')
    assert.equal(rejected.stages.find((s) => s.stageId === 'implementation').status, 'cancelled')
    assert.ok(rejected.patchProposals.every((p) => p.approved === false))
  })

  test('38. Full-team workflow blocks honestly when Bridge offline, then resumes with real CLI artifact handoff', async () => {
    const sim = simulation.createInitialSimState()
    const registry = new aiOffice.AgentRegistry()
    const token = 'pduav-phase3-team-token'

    const seenPrompts = []
    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token,
      probeFn: () => [
        {
          id: 'cli-agy',
          provider: 'agy',
          binaryFound: true,
          binaryPath: process.execPath,
          version: process.version,
          status: 'idle',
          authStatus: 'unverified_until_run',
          readOnlyEnforced: true,
        },
        {
          id: 'cli-claude',
          provider: 'claude',
          binaryFound: true,
          binaryPath: process.execPath,
          version: process.version,
          status: 'idle',
          authStatus: 'unverified_until_run',
          readOnlyEnforced: true,
        },
        {
          id: 'cli-gemini',
          provider: 'gemini',
          binaryFound: true,
          binaryPath: process.execPath,
          version: process.version,
          status: 'idle',
          authStatus: 'unverified_until_run',
          readOnlyEnforced: true,
        },
      ],
      spawnImpl: (_bin, args, opts) => {
        const promptArg = args.find((a) => typeof a === 'string' && a.includes('Yêu cầu dự án:')) || ''
        seenPrompts.push(promptArg)
        return spawn(process.execPath, ['-e', 'console.log("CLI_STAGE_OK")'], opts)
      },
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const bridgeAdapter = new aiOffice.LocalBridgeHttpAdapter({ baseUrl, token: '' })
      const orchestrator = new aiOffice.TaskOrchestrator({
        registry,
        adapters: [new aiOffice.LocalEngineeringAdapter(), bridgeAdapter],
      })
      const wfManager = new aiOffice.EngineeringWorkflowManager({ registry, orchestrator })

      // 1) Bridge chưa xác thực -> full_team dừng ở Stage 1 blocked, KHÔNG tạo kết quả giả
      const wf = wfManager.createWorkflow({
        request: 'Mạch ESP32 + BH1750',
        scope: 'full_team',
        catalog,
        currentParts: [],
        currentWires: [],
        sim,
      })
      const blocked = await wfManager.startWorkflow(wf.id)
      assert.equal(blocked.status, 'blocked')
      assert.equal(blocked.stages[0].status, 'blocked')
      assert.equal(blocked.stages[0].failureKind, 'bridge_offline')
      assert.equal(blocked.artifacts.length, 0)

      // 2) Kết nối Bridge thật -> Resume an toàn -> chạy agy (Stage 1), claude (Stage 2), DAG (Stage 3), autowire (Stage 4) -> dừng Stage 5 Approval
      bridgeAdapter.setToken(token)
      await orchestrator.refreshRuntimeHealth()
      const resumed = await wfManager.resumeWorkflow(wf.id)
      assert.equal(resumed.status, 'awaiting_approval')
      assert.equal(resumed.stages.find((s) => s.stageId === 'requirement_analysis').status, 'completed')
      assert.equal(resumed.stages.find((s) => s.stageId === 'architecture').status, 'completed')
      assert.ok(seenPrompts.length >= 2)
      assert.ok(seenPrompts[1].includes('ARTIFACT'), 'Architect stage must receive upstream handoff artifact')

      // 3) Phê duyệt Stage 5 -> Developer -> Tester -> Reviewer (gemini) -> Stage 9
      const afterImpl = await wfManager.approveGate(wf.id, 'approval', 'user-tri')
      assert.equal(afterImpl.stages.find((s) => s.stageId === 'review').status, 'completed')
      assert.equal(afterImpl.status, 'awaiting_approval')
      const finalWf = await wfManager.approveGate(wf.id, 'integration_approval', 'user-tri')
      assert.equal(finalWf.status, 'completed')
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  test('39. Reliability policy classifies CLI errors, bounds retries, forbids fallback & handles timeout', async () => {
    const auth = aiOffice.classifyRuntimeFailure('HTTP 401 Unauthorized: login required')
    assert.equal(auth.kind, 'auth_failure')
    assert.equal(auth.retryable, false)
    assert.equal(aiOffice.evaluateRetryDecision(auth, 1, 2).shouldRetry, false)
    assert.equal(aiOffice.evaluateRetryDecision(auth, 1, 2).allowAgentFallback, false)

    const quota = aiOffice.classifyRuntimeFailure('429 RESOURCE_EXHAUSTED quota exceeded')
    assert.equal(quota.kind, 'quota_exceeded')
    assert.equal(quota.retryable, false)

    const timeout = aiOffice.classifyRuntimeFailure('CLI bị dừng do vượt quá timeout 1000ms')
    assert.equal(timeout.kind, 'timeout')
    assert.equal(timeout.retryable, true)
    assert.equal(aiOffice.evaluateRetryDecision(timeout, 1, 2).shouldRetry, true)
    assert.equal(aiOffice.evaluateRetryDecision(timeout, 2, 2).shouldRetry, false)
    assert.equal(aiOffice.evaluateRetryDecision(timeout, 1, 2).allowAgentFallback, false)

    // Kiểm thử thực tế timeout + bounded retry (2 lần) qua Bridge
    const sim = simulation.createInitialSimState()
    const registry = new aiOffice.AgentRegistry()
    const token = 'pduav-timeout-test-token'
    let spawnCount = 0
    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token,
      defaultTimeoutMs: 1_000,
      probeFn: () => [
        {
          id: 'cli-agy',
          provider: 'agy',
          binaryFound: true,
          binaryPath: process.execPath,
          version: process.version,
          status: 'idle',
          authStatus: 'unverified_until_run',
          readOnlyEnforced: true,
        },
      ],
      spawnImpl: (_bin, _args, opts) => {
        spawnCount += 1
        return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], opts)
      },
    })
    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()

    try {
      const adapter = new aiOffice.LocalBridgeHttpAdapter({
        baseUrl: `http://127.0.0.1:${port}`,
        token,
      })
      const orchestrator = new aiOffice.TaskOrchestrator({
        registry,
        adapters: [adapter],
      })
      await orchestrator.refreshRuntimeHealth()
      const wfManager = new aiOffice.EngineeringWorkflowManager({ registry, orchestrator })

      const wf = wfManager.createWorkflow({
        request: 'Test timeout retry',
        scope: 'full_team',
        catalog,
        currentParts: [],
        currentWires: [],
        sim,
        maxAttemptsPerStage: 2,
      })
      const failed = await wfManager.startWorkflow(wf.id)
      assert.equal(failed.status, 'failed')
      assert.equal(failed.stages[0].failureKind, 'timeout')
      assert.equal(failed.stages[0].attempts, 2)
      assert.equal(spawnCount, 2)
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  test('40. Workspace safety redacts secrets and blocks path traversal / shell injection in patch artifacts', () => {
    const raw =
      'API_KEY=sk-proj-1234567890abcdef123456 X-PDUAV-Bridge-Token: abcdef0123456789 Bearer mySuperSecretJwtToken123'
    const redacted = aiOffice.redactSecrets(raw)
    assert.equal(redacted.includes('sk-proj-1234567890abcdef123456'), false)
    assert.equal(redacted.includes('abcdef0123456789'), false)
    assert.equal(redacted.includes('mySuperSecretJwtToken123'), false)

    const store = new aiOffice.ArtifactStore()
    assert.throws(
      () =>
        store.publish({
          workflowId: 'wf_sec',
          stageId: 'implementation',
          producedByRoleId: 'developer',
          producedByAgentId: 'worker-esp32-codegen',
          source: 'LOCAL_ENGINE',
          kind: 'patch_proposal',
          title: 'Bad path',
          summary: 'Escape',
          content: 'test',
          patchProposals: [
            { targetPath: '../../etc/passwd', action: 'modify', summary: 'x', preview: 'x' },
          ],
        }),
      /ngoài workspace/,
    )

    assert.throws(
      () =>
        store.publish({
          workflowId: 'wf_sec',
          stageId: 'implementation',
          producedByRoleId: 'developer',
          producedByAgentId: 'worker-esp32-codegen',
          source: 'LOCAL_ENGINE',
          kind: 'patch_proposal',
          title: 'Dangerous shell',
          summary: 'Shell',
          content: 'test',
          patchProposals: [
            {
              targetPath: 'src/workspace/script.txt',
              action: 'create',
              summary: 'bad',
              preview: 'rm -rf /home/tri',
            },
          ],
        }),
      /an toàn/,
    )
  })

  test('41. Cancelling a workflow safely marks remaining stages cancelled', async () => {
    const sim = simulation.createInitialSimState()
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({
      registry,
      adapters: [new aiOffice.LocalEngineeringAdapter()],
    })
    const wfManager = new aiOffice.EngineeringWorkflowManager({ registry, orchestrator })

    const wf = wfManager.createWorkflow({
      request: 'Mạch ESP32 + LED và điện trở',
      scope: 'local_electronics',
      catalog,
      currentParts: [],
      currentWires: [],
      sim,
    })
    await wfManager.startWorkflow(wf.id)
    const cancelled = await wfManager.cancelWorkflow(wf.id)
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.stages.find((s) => s.stageId === 'approval').status, 'cancelled')
    assert.equal(cancelled.stages.find((s) => s.stageId === 'integration_approval').status, 'cancelled')
  })

  /* ========================================================================
     OpenCode CLI Real Integration Tests (Zero Billing + READ-ONLY)
     ======================================================================== */

  test('42. Real Ubuntu probe detects OpenCode binary, version, free models, and auth without billing', () => {
    const probed = probeCliProviders()
    const oc = probed.find((a) => a.provider === 'opencode')
    assert.ok(oc, 'opencode must be registered in probeCliProviders')
    assert.equal(oc.id, 'cli-opencode')
    assert.equal(oc.binaryFound, true, 'expected real OpenCode binary installed on Ubuntu')
    assert.match(oc.binaryPath, /opencode$/)
    assert.ok(oc.version && oc.version.includes('opencode'), `expected real version, got ${oc.version}`)
    assert.equal(oc.readOnlyEnforced, true)
    assert.ok(Array.isArray(oc.freeModels) && oc.freeModels.length > 0, 'expected verified *-free models')
    assert.ok(isFreeOpenCodeModel(oc.defaultModel), `defaultModel must be free-tier, got ${oc.defaultModel}`)
    assert.ok(['free_tier_only', 'verified', 'auth_required'].includes(oc.authStatus))
  })

  test('43. OpenCode CLI arg builder enforces --agent plan (READ-ONLY), no --auto, and blocks paid models', () => {
    const args = buildReadOnlyCliArgs('opencode', 'Review component React', {
      model: 'opencode/deepseek-v4.1-flash-free',
      capability: 'frontend.read_only',
    })
    assert.equal(args[0], 'run')
    assert.ok(args.includes('--agent'))
    assert.equal(args[args.indexOf('--agent') + 1], 'plan')
    assert.ok(args.includes('--archived'))
    assert.ok(args.includes('--model'))
    assert.equal(args[args.indexOf('--model') + 1], 'opencode/deepseek-v4.1-flash-free')
    assert.equal(args.includes('--auto'), false, 'must NEVER pass --auto in READ-ONLY mode')

    // Chặn model không thuộc *-free để không phát sinh API billing ngoài ý muốn
    assert.throws(
      () =>
        buildReadOnlyCliArgs('opencode', 'Test', {
          model: 'openai/gpt-5',
          allowPaidModel: false,
        }),
      /billing/i,
    )
    assert.throws(
      () =>
        buildReadOnlyCliArgs('opencode', 'Test', {
          model: 'opencode/big-pickle',
          allowPaidModel: false,
        }),
      /billing/i,
    )
  })

  test('44. OpenCodeAdapter integrates with Registry, TaskOrchestrator, SSE Runtime Logs, and billing guard', async () => {
    const token = 'pduav-opencode-test-token'
    const capturedArgs = []
    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token,
      probeFn: () => [
        {
          id: 'cli-opencode',
          provider: 'opencode',
          binaryFound: true,
          binaryPath: process.execPath,
          version: 'opencode v2.4.3',
          status: 'idle',
          authStatus: 'free_tier_only',
          readOnlyEnforced: true,
          availableModels: ['opencode/deepseek-v4.1-flash-free', 'opencode/big-pickle'],
          freeModels: ['opencode/deepseek-v4.1-flash-free'],
          defaultModel: 'opencode/deepseek-v4.1-flash-free',
          authenticatedProviders: [],
        },
      ],
      spawnImpl: (_bin, args, opts) => {
        capturedArgs.push(args)
        return spawn(
          process.execPath,
          ['-e', 'console.log("OPENCODE_REFACTOR_PROPOSAL_OK"); console.error("STDERR_DIAG")'],
          opts,
        )
      },
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const registry = new aiOffice.AgentRegistry()
      // Trước khi xác minh Bridge -> bắt buộc disconnected
      assert.equal(registry.get('cli-opencode').status, 'disconnected')

      const openCodeAdapter = new aiOffice.OpenCodeAdapter({ baseUrl, token })
      const orchestrator = new aiOffice.TaskOrchestrator({
        registry,
        adapters: [openCodeAdapter],
      })

      await orchestrator.refreshRuntimeHealth()
      const rec = registry.get('cli-opencode')
      assert.equal(rec.status, 'idle')
      assert.equal(rec.authStatus, 'free_tier_only')
      assert.deepEqual(rec.freeModels, ['opencode/deepseek-v4.1-flash-free'])

      // Thực thi thật 4 nhóm capability: coding, frontend, refactor, review
      for (const cap of ['coding.read_only', 'frontend.read_only', 'refactor.read_only', 'review.read_only']) {
        const task = orchestrator.submitTask({
          title: `OpenCode ${cap}`,
          capability: cap,
          preferredAgentId: 'cli-opencode',
          userInitiated: true,
          payload: {
            prompt: `Kiểm tra ${cap}`,
            model: 'opencode/deepseek-v4.1-flash-free',
            workingSubdir: 'src/components/aiOffice',
          },
        })
        const done = await orchestrator.waitForTask(task.id)
        assert.equal(done.status, 'completed')
        assert.equal(done.output.provider, 'opencode')
        assert.equal(done.output.readOnlyEnforced, true)
        assert.match(done.output.stdout, /OPENCODE_REFACTOR_PROPOSAL_OK/)
        assert.ok(done.logs.some((l) => l.stream === 'stderr' && l.message.includes('STDERR_DIAG')))
      }
      assert.equal(capturedArgs.length, 4)

      // Chặn model trả phí ở cả Adapter lẫn Bridge
      const paidTask = orchestrator.submitTask({
        title: 'Blocked paid model',
        capability: 'coding.read_only',
        preferredAgentId: 'cli-opencode',
        userInitiated: true,
        payload: { prompt: 'Test', model: 'anthropic/claude-opus', allowPaidModel: false },
      })
      const paidDone = await orchestrator.waitForTask(paidTask.id)
      assert.equal(paidDone.status, 'failed')
      assert.match(paidDone.error, /billing/i)
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  test('45. AI Office OpenCode Engineer workstation reflects real disconnected -> idle -> completed state', () => {
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({ registry })
    let snaps = aiOffice.computeOfficeWorkstationStates(registry, orchestrator)
    let ocDesk = snaps.find((s) => s.role.roleId === 'opencode')
    assert.ok(ocDesk)
    assert.equal(ocDesk.runtimeTag, 'EXTERNAL_CLI')
    assert.equal(ocDesk.visualStatus, 'disconnected')

    registry.syncRuntimeHealth({
      adapterId: aiOffice.OPENCODE_ADAPTER_ID,
      kind: 'external_cli',
      healthy: true,
      reachable: true,
      mode: 'read_only',
      checkedAt: new Date().toISOString(),
      agents: [
        {
          id: 'cli-opencode',
          provider: 'opencode',
          binaryFound: true,
          binaryPath: '/home/tri/.opencode/bin/opencode',
          version: 'opencode v2.4.3',
          status: 'idle',
          authStatus: 'free_tier_only',
          readOnlyEnforced: true,
          freeModels: ['opencode/deepseek-v4.1-flash-free'],
          defaultModel: 'opencode/deepseek-v4.1-flash-free',
        },
      ],
    })
    snaps = aiOffice.computeOfficeWorkstationStates(registry, orchestrator)
    ocDesk = snaps.find((s) => s.role.roleId === 'opencode')
    assert.equal(ocDesk.visualStatus, 'idle')
    assert.equal(ocDesk.agent.defaultModel, 'opencode/deepseek-v4.1-flash-free')
  })

  /* ========================================================================
     Qwen Code CLI v0.29.3 Real Integration Tests (Zero Billing + READ-ONLY)
     ======================================================================== */

  test('46. Real Ubuntu probe detects Qwen Code CLI v0.29.3, real auth/model state (0 billing) & keeps OpenCode intact', () => {
    const probed = probeCliProviders()
    assert.equal(probed.filter((a) => a.provider === 'opencode').length, 1, 'must not duplicate opencode')
    assert.equal(probed.filter((a) => a.provider === 'qwen').length, 1, 'must register exactly one qwen provider')

    const qwen = probed.find((a) => a.provider === 'qwen')
    assert.ok(qwen, 'qwen must be present in probeCliProviders')
    assert.equal(qwen.id, 'cli-qwen')
    assert.equal(qwen.binaryFound, true, 'expected real Qwen Code CLI installed on Ubuntu')
    assert.match(qwen.binaryPath, /qwen$/)
    assert.equal(qwen.version, '0.29.3')
    assert.equal(qwen.readOnlyEnforced, true)
    assert.ok(['auth_required', 'free_tier_only', 'verified'].includes(qwen.authStatus))

    // Kiểm tra probeQwenMetadata với môi trường trống hoàn toàn -> trung thực auth_required, 0 model
    const emptyMeta = probeQwenMetadata({ homeDir: '/tmp/pduav-nonexistent-qwen-home', env: {} })
    assert.equal(emptyMeta.authStatus, 'auth_required')
    assert.deepEqual(emptyMeta.authenticatedProviders, [])
    assert.deepEqual(emptyMeta.availableModels, [])
    assert.equal(emptyMeta.defaultModel, undefined)
  })

  test('47. Qwen CLI arg builder enforces --approval-mode plan (READ-ONLY), no yolo, and billing guard', () => {
    const args = buildReadOnlyCliArgs('qwen', 'Review mã nguồn aiOffice', {
      authType: 'qwen-oauth',
      model: 'coder-model',
      capability: 'review.read_only',
    })
    assert.ok(args.includes('--approval-mode'))
    assert.equal(args[args.indexOf('--approval-mode') + 1], 'plan')
    assert.ok(args.includes('--output-format'))
    assert.equal(args[args.indexOf('--output-format') + 1], 'text')
    assert.ok(args.includes('--chat-recording=false'))
    assert.ok(args.includes('--auth-type'))
    assert.equal(args[args.indexOf('--auth-type') + 1], 'qwen-oauth')
    assert.ok(args.includes('--model'))
    assert.equal(args[args.indexOf('--model') + 1], 'coder-model')
    assert.ok(args.includes('--'))
    assert.equal(args.includes('-y'), false, 'must NEVER pass -y')
    assert.equal(args.includes('--yolo'), false, 'must NEVER pass --yolo')
    assert.equal(args.includes('--allowed-tools'), false, 'must NEVER pass --allowed-tools')
    assert.equal(args.includes('auto-edit'), false)

    // Chặn auth trả phí / model trả phí khi allowPaidModel !== true
    assert.equal(isFreeQwenRequest({ authType: 'openai', allowPaidModel: false }), false)
    assert.equal(isFreeQwenRequest({ authType: 'qwen-oauth', model: 'coder-model', allowPaidModel: false }), true)
    for (const paidAuth of ['openai', 'openai-responses', 'anthropic', 'gemini', 'vertex-ai', 'qwen-subscription']) {
      assert.throws(
        () =>
          buildReadOnlyCliArgs('qwen', 'Test', {
            authType: paidAuth,
            allowPaidModel: false,
          }),
        /billing/i,
      )
    }
    assert.throws(
      () =>
        buildReadOnlyCliArgs('qwen', 'Test', {
          model: 'gpt-5',
          allowPaidModel: false,
        }),
      /billing/i,
    )
  })

  test('48. QwenCodeAdapter integrates with Registry, TaskOrchestrator, SSE Runtime Logs, auth & billing guards', async () => {
    const token = 'pduav-qwen-test-token'
    let probeAuthenticated = false
    const capturedArgs = []

    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token,
      probeFn: () => [
        {
          id: 'cli-qwen',
          provider: 'qwen',
          binaryFound: true,
          binaryPath: process.execPath,
          version: '0.29.3',
          status: probeAuthenticated ? 'idle' : 'unavailable',
          authStatus: probeAuthenticated ? 'free_tier_only' : 'auth_required',
          readOnlyEnforced: true,
          availableModels: probeAuthenticated ? ['coder-model', 'vision-model'] : [],
          freeModels: probeAuthenticated ? ['coder-model', 'vision-model'] : [],
          defaultModel: probeAuthenticated ? 'coder-model' : undefined,
          authenticatedProviders: probeAuthenticated ? ['qwen-oauth'] : [],
          hasPaidAuth: false,
        },
      ],
      spawnImpl: (_bin, args, opts) => {
        capturedArgs.push(args)
        return spawn(
          process.execPath,
          ['-e', 'console.log("QWEN_READONLY_REVIEW_OK"); console.error("QWEN_STDERR_TRACE")'],
          opts,
        )
      },
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const registry = new aiOffice.AgentRegistry()
      assert.equal(registry.get('cli-qwen').status, 'disconnected')
      assert.equal(registry.get('cli-qwen').adapterId, aiOffice.QWEN_ADAPTER_ID)

      const qwenAdapter = new aiOffice.QwenCodeAdapter({ baseUrl, token })
      const orchestrator = new aiOffice.TaskOrchestrator({
        registry,
        adapters: [qwenAdapter],
      })

      // 1) Khi chưa xác thực (auth_required) -> trạng thái unavailable, không chạy giả
      await orchestrator.refreshRuntimeHealth()
      assert.equal(registry.get('cli-qwen').status, 'unavailable')
      assert.equal(registry.get('cli-qwen').authStatus, 'auth_required')
      assert.equal(registry.get('cli-qwen').version, '0.29.3')

      // Bridge cũng từ chối trực tiếp POST /tasks với 503 AUTH_REQUIRED
      const unauthRes = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': token,
        },
        body: JSON.stringify({
          provider: 'qwen',
          prompt: 'Test unauth',
          userInitiated: true,
        }),
      })
      assert.equal(unauthRes.status, 503)

      // 2) Khi đã xác thực qwen-oauth (free-tier) -> idle, chạy thật + stream SSE stdout/stderr
      probeAuthenticated = true
      await orchestrator.refreshRuntimeHealth()
      assert.equal(registry.get('cli-qwen').status, 'idle')
      assert.equal(registry.get('cli-qwen').authStatus, 'free_tier_only')

      const okTask = orchestrator.submitTask({
        title: 'Qwen Code Review READ-ONLY',
        capability: 'review.read_only',
        preferredAgentId: 'cli-qwen',
        userInitiated: true,
        payload: {
          prompt: 'Kiểm tra src/engine/aiOffice',
          authType: 'qwen-oauth',
          model: 'coder-model',
          workingSubdir: 'src/engine/aiOffice',
        },
      })
      const done = await orchestrator.waitForTask(okTask.id)
      assert.equal(done.status, 'completed')
      assert.equal(done.output.provider, 'qwen')
      assert.equal(done.output.readOnlyEnforced, true)
      assert.match(done.output.stdout, /QWEN_READONLY_REVIEW_OK/)
      assert.ok(done.logs.some((l) => l.stream === 'stderr' && l.message.includes('QWEN_STDERR_TRACE')))
      assert.equal(capturedArgs.length, 1)
      assert.ok(capturedArgs[0].includes('--approval-mode'))
      assert.equal(capturedArgs[0][capturedArgs[0].indexOf('--approval-mode') + 1], 'plan')

      // 3) Chặn billing trả phí ở Adapter
      const paidTask = orchestrator.submitTask({
        title: 'Blocked paid Qwen auth',
        capability: 'coding.read_only',
        preferredAgentId: 'cli-qwen',
        userInitiated: true,
        payload: { prompt: 'Test', authType: 'openai', allowPaidModel: false },
      })
      const paidDone = await orchestrator.waitForTask(paidTask.id)
      assert.equal(paidDone.status, 'failed')
      assert.match(paidDone.error, /billing/i)
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  test('49. QwenCodeAdapter supports ApprovalGate (approve/reject, blocks file_write) and real cancellation', async () => {
    const token = 'pduav-qwen-approval-cancel-token'
    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token,
      probeFn: () => [
        {
          id: 'cli-qwen',
          provider: 'qwen',
          binaryFound: true,
          binaryPath: process.execPath,
          version: '0.29.3',
          status: 'idle',
          authStatus: 'free_tier_only',
          readOnlyEnforced: true,
          freeModels: ['coder-model'],
          defaultModel: 'coder-model',
          authenticatedProviders: ['qwen-oauth'],
          hasPaidAuth: false,
        },
      ],
      spawnImpl: (_bin, args, opts) => {
        const isLong = args.some((a) => typeof a === 'string' && a.includes('QWEN_SLEEP_LONG'))
        if (isLong) {
          return spawn(process.execPath, ['-e', 'console.log("QWEN_RUNNING"); setTimeout(() => {}, 30000)'], opts)
        }
        return spawn(process.execPath, ['-e', 'console.log("QWEN_APPROVED_EXEC_OK")'], opts)
      },
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const registry = new aiOffice.AgentRegistry()
      const qwenAdapter = new aiOffice.QwenCodeAdapter({ baseUrl, token })
      const orchestrator = new aiOffice.TaskOrchestrator({
        registry,
        adapters: [qwenAdapter],
      })
      await orchestrator.refreshRuntimeHealth()

      // 1) ApprovalGate reject -> hủy ngay, không chạy CLI
      const rejectedTask = orchestrator.submitTask({
        title: 'Qwen gated (reject)',
        capability: 'coding.read_only',
        preferredAgentId: 'cli-qwen',
        userInitiated: true,
        requiresWriteApproval: true,
        approvalAction: 'cli_execute',
        payload: { prompt: 'Đề xuất refactor', authType: 'qwen-oauth' },
      })
      assert.equal(rejectedTask.status, 'awaiting_approval')
      orchestrator.rejectTask(rejectedTask.id, 'user-tri', 'Không duyệt chạy')
      assert.equal(orchestrator.getTask(rejectedTask.id).status, 'cancelled')

      // 2) ApprovalGate approve (cli_execute) -> chạy READ-ONLY thành công
      const approvedTask = orchestrator.submitTask({
        title: 'Qwen gated (approve)',
        capability: 'coding.read_only',
        preferredAgentId: 'cli-qwen',
        userInitiated: true,
        requiresWriteApproval: true,
        approvalAction: 'cli_execute',
        payload: { prompt: 'Đề xuất refactor', authType: 'qwen-oauth' },
      })
      assert.equal(approvedTask.status, 'awaiting_approval')
      orchestrator.approveTask(approvedTask.id, 'user-tri')
      const approvedDone = await orchestrator.waitForTask(approvedTask.id)
      assert.equal(approvedDone.status, 'completed')
      assert.equal(approvedDone.approvalStatus, 'approved')
      assert.match(approvedDone.output.stdout, /QWEN_APPROVED_EXEC_OK/)

      // 3) Yêu cầu file_write vẫn bị chặn dù đã qua ApprovalGate vì Bridge khóa READ-ONLY
      const fileWriteTask = orchestrator.submitTask({
        title: 'Qwen file_write blocked',
        capability: 'coding.read_only',
        preferredAgentId: 'cli-qwen',
        userInitiated: true,
        requiresWriteApproval: true,
        approvalAction: 'file_write',
        targetPaths: ['src/engine/demo.ts'],
        payload: { prompt: 'Ghi file', authType: 'qwen-oauth' },
      })
      orchestrator.approveTask(fileWriteTask.id, 'user-tri')
      const fileWriteDone = await orchestrator.waitForTask(fileWriteTask.id)
      assert.equal(fileWriteDone.status, 'failed')
      assert.match(fileWriteDone.error, /READ-ONLY/)

      // 4) Cancellation tiến trình đang chạy thật
      const longTask = orchestrator.submitTask({
        title: 'Qwen long running cancel',
        capability: 'analysis.read_only',
        preferredAgentId: 'cli-qwen',
        userInitiated: true,
        payload: { prompt: 'QWEN_SLEEP_LONG', authType: 'qwen-oauth' },
      })
      await new Promise((resolve) => setTimeout(resolve, 120))
      const cancelled = await orchestrator.cancelTask(longTask.id)
      assert.equal(cancelled, true)
      const cancelledDone = await orchestrator.waitForTask(longTask.id)
      assert.equal(cancelledDone.status, 'cancelled')
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  test('50. AI Office Qwen Code workstation reflects disconnected -> unavailable (auth_required) -> idle honestly', () => {
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({ registry })

    let snaps = aiOffice.computeOfficeWorkstationStates(registry, orchestrator)
    let qwenDesk = snaps.find((s) => s.role.roleId === 'qwen')
    assert.ok(qwenDesk)
    assert.equal(qwenDesk.runtimeTag, 'EXTERNAL_CLI')
    assert.equal(qwenDesk.visualStatus, 'disconnected')

    // Bridge online nhưng chưa xác thực Qwen -> unavailable + hiển thị đúng version 0.29.3
    registry.syncRuntimeHealth({
      adapterId: aiOffice.QWEN_ADAPTER_ID,
      kind: 'external_cli',
      healthy: true,
      reachable: true,
      mode: 'read_only',
      checkedAt: new Date().toISOString(),
      agents: [
        {
          id: 'cli-qwen',
          provider: 'qwen',
          binaryFound: true,
          binaryPath: '/home/tri/.local/bin/qwen',
          version: '0.29.3',
          status: 'unavailable',
          authStatus: 'auth_required',
          readOnlyEnforced: true,
          note: 'Chưa xác thực Qwen Code CLI',
        },
      ],
    })
    snaps = aiOffice.computeOfficeWorkstationStates(registry, orchestrator)
    qwenDesk = snaps.find((s) => s.role.roleId === 'qwen')
    assert.equal(qwenDesk.visualStatus, 'unavailable')
    assert.equal(qwenDesk.agent.version, '0.29.3')
    assert.equal(qwenDesk.agent.authStatus, 'auth_required')
    // Không ảnh hưởng trạng thái OpenCode
    assert.equal(snaps.find((s) => s.role.roleId === 'opencode').visualStatus, 'disconnected')

    // Khi đã xác thực qwen-oauth -> idle
    registry.syncRuntimeHealth({
      adapterId: aiOffice.QWEN_ADAPTER_ID,
      kind: 'external_cli',
      healthy: true,
      reachable: true,
      mode: 'read_only',
      checkedAt: new Date().toISOString(),
      agents: [
        {
          id: 'cli-qwen',
          provider: 'qwen',
          binaryFound: true,
          binaryPath: '/home/tri/.local/bin/qwen',
          version: '0.29.3',
          status: 'idle',
          authStatus: 'free_tier_only',
          readOnlyEnforced: true,
          freeModels: ['coder-model'],
          defaultModel: 'coder-model',
          authenticatedProviders: ['qwen-oauth'],
        },
      ],
    })
    snaps = aiOffice.computeOfficeWorkstationStates(registry, orchestrator)
    qwenDesk = snaps.find((s) => s.role.roleId === 'qwen')
    assert.equal(qwenDesk.visualStatus, 'idle')
    assert.equal(qwenDesk.agent.defaultModel, 'coder-model')
  })

  /* ========================================================================
     Aider CLI v0.86.2 Real Integration Tests (Ollama/API, Verify, Approved Edit)
     ======================================================================== */

  test('51. Real Ubuntu probe detects Aider CLI v0.86.2, distinguishes local_model/api_model/model_unavailable/auth_required & keeps other CLIs intact', () => {
    const probed = probeCliProviders()
    for (const expectedProvider of ['agy', 'gemini', 'claude', 'opencode', 'qwen', 'aider']) {
      assert.equal(
        probed.filter((a) => a.provider === expectedProvider).length,
        1,
        `expected exactly one ${expectedProvider} provider`,
      )
    }

    const aider = probed.find((a) => a.provider === 'aider')
    assert.ok(aider, 'aider must be present in probeCliProviders')
    assert.equal(aider.id, 'cli-aider')
    assert.equal(aider.binaryFound, true, 'expected real Aider binary installed on Ubuntu')
    assert.match(aider.binaryPath, /aider$/)
    assert.match(aider.version, /^aider 0\.86\.2/)
    assert.equal(aider.readOnlyEnforced, true)
    assert.equal(aider.llmVerified, false, 'must NEVER report llmVerified=true from static probe')
    assert.notEqual(aider.readinessState, 'ready', 'must NEVER report ready before real LLM call succeeds')

    const noOllama = () => ({ ollamaInstalled: false, ollamaReachable: false, models: [] })
    // 1) Không có Ollama và không có API key -> auth_required
    const emptyMeta = probeAiderMetadata({
      homeDir: '/tmp/pduav-nonexistent-aider-home',
      workspaceRoot: '/tmp/pduav-nonexistent-aider-ws',
      env: {},
      probeOllamaFn: noOllama,
    })
    assert.equal(emptyMeta.modelSource, 'auth_required')
    assert.equal(emptyMeta.authStatus, 'auth_required')
    assert.equal(emptyMeta.readinessState, 'auth_required')
    assert.deepEqual(emptyMeta.availableModels, [])

    // 2) Ollama đã cài nhưng 0 model -> model_unavailable (Model Missing)
    const emptyOllamaMeta = probeAiderMetadata({
      homeDir: '/tmp/pduav-nonexistent-aider-home',
      workspaceRoot: '/tmp/pduav-nonexistent-aider-ws',
      env: {},
      probeOllamaFn: () => ({ ollamaInstalled: true, ollamaReachable: true, models: [] }),
    })
    assert.equal(emptyOllamaMeta.modelSource, 'model_unavailable')
    assert.equal(emptyOllamaMeta.authStatus, 'model_unavailable')
    assert.equal(emptyOllamaMeta.readinessState, 'model_unavailable')

    // 3) Ollama có model thực tế -> local_model + ollama_chat/<model> + installed (chưa ready!)
    const localOllamaMeta = probeAiderMetadata({
      homeDir: '/tmp/pduav-nonexistent-aider-home',
      workspaceRoot: '/tmp/pduav-nonexistent-aider-ws',
      env: {},
      probeOllamaFn: () => ({
        ollamaInstalled: true,
        ollamaReachable: true,
        models: ['ollama_chat/qwen2.5-coder:7b'],
      }),
    })
    assert.equal(localOllamaMeta.modelSource, 'local_model')
    assert.equal(localOllamaMeta.authStatus, 'free_tier_only')
    assert.equal(localOllamaMeta.readinessState, 'installed')
    assert.equal(localOllamaMeta.defaultModel, 'ollama_chat/qwen2.5-coder:7b')

    // 4) API key có giá trị nhưng chưa chỉ định model -> model_unavailable + KHÔNG lộ giá trị secret
    const secretSentinel = 'sk-test-never-leak-1234567890abcdef'
    const keyOnlyMeta = probeAiderMetadata({
      homeDir: '/tmp/pduav-nonexistent-aider-home',
      workspaceRoot: '/tmp/pduav-nonexistent-aider-ws',
      env: { OPENAI_API_KEY: secretSentinel },
      probeOllamaFn: noOllama,
    })
    assert.equal(keyOnlyMeta.modelSource, 'model_unavailable')
    assert.equal(JSON.stringify(keyOnlyMeta).includes(secretSentinel), false)

    // 5) API key + AIDER_MODEL -> api_model + installed (chưa ready) + không lộ secret
    const apiModelMeta = probeAiderMetadata({
      homeDir: '/tmp/pduav-nonexistent-aider-home',
      workspaceRoot: '/tmp/pduav-nonexistent-aider-ws',
      env: { OPENAI_API_KEY: secretSentinel, AIDER_MODEL: 'gpt-4o-mini' },
      probeOllamaFn: noOllama,
    })
    assert.equal(apiModelMeta.modelSource, 'api_model')
    assert.equal(apiModelMeta.authStatus, 'verified')
    assert.equal(apiModelMeta.readinessState, 'installed')
    assert.equal(apiModelMeta.defaultModel, 'gpt-4o-mini')
    assert.equal(JSON.stringify(apiModelMeta).includes(secretSentinel), false)
  })

  test('52. Aider CLI arg builders enforce real --chat-mode ask (no dry-run), scoped approved edit & billing guard', () => {
    const askArgs = buildReadOnlyCliArgs('aider', 'Phân tích kiến trúc AI Office', {
      model: 'ollama_chat/qwen2.5-coder:7b',
      hasLocalProvider: true,
      capability: 'review.read_only',
    })
    assert.ok(askArgs.includes('--chat-mode'))
    assert.equal(askArgs[askArgs.indexOf('--chat-mode') + 1], 'ask')
    assert.equal(askArgs.includes('--dry-run'), false, 'must NOT use --dry-run to fake LLM readiness')
    assert.ok(askArgs.includes('--no-auto-commits'))
    assert.ok(askArgs.includes('--no-dirty-commits'))
    assert.ok(askArgs.includes('--no-gitignore'))
    assert.ok(askArgs.includes('--no-suggest-shell-commands'))
    assert.ok(askArgs.includes('--no-pretty'))
    assert.ok(askArgs.includes('--no-stream'))
    assert.ok(askArgs.includes('--subtree-only'))
    assert.equal(askArgs[askArgs.indexOf('--model') + 1], 'ollama_chat/qwen2.5-coder:7b')
    assert.ok(askArgs.includes('--message'))
    for (const forbidden of ['--yes-always', '--apply', '--commit', '--file', '--openai-api-key', '--api-key']) {
      assert.equal(askArgs.includes(forbidden), false, `read-only ask must NEVER pass ${forbidden}`)
    }

    // Approved scoped edit args: --chat-mode code + --file chỉ cho targetPaths đã duyệt
    const editArgs = buildAiderApprovedEditArgs('Thêm comment JSDoc', ['src/utils/demo.ts'], {
      model: 'ollama_chat/qwen2.5-coder:7b',
      hasLocalProvider: true,
      approvalId: 'apr_1',
    })
    assert.equal(editArgs[editArgs.indexOf('--chat-mode') + 1], 'code')
    assert.equal(editArgs[editArgs.indexOf('--file') + 1], 'src/utils/demo.ts')
    assert.ok(editArgs.includes('--no-auto-commits'))
    assert.ok(editArgs.includes('--no-suggest-shell-commands'))
    assert.throws(() => buildAiderApprovedEditArgs('Edit', [], { model: 'ollama_chat/qwen2.5-coder:7b' }), /targetPaths/)

    // Workspace file confinement
    assert.throws(() => resolveSafeWorkspaceFile(process.cwd(), '../../etc/passwd'), /vượt ra ngoài|ngược thư mục/)
    assert.throws(() => resolveSafeWorkspaceFile(process.cwd(), '.env.local'), /nhạy cảm/)
    assert.throws(() => resolveSafeWorkspaceFile(process.cwd(), '.git/config'), /nhạy cảm/)
    assert.equal(resolveSafeWorkspaceFile(process.cwd(), 'src/engine/erc.ts').normalizedRel, 'src/engine/erc.ts')

    // Billing guard
    assert.equal(isFreeAiderRequest({ model: 'ollama_chat/qwen2.5-coder:7b', allowPaidModel: false }), true)
    assert.equal(isFreeAiderRequest({ model: 'gpt-4o', allowPaidModel: false }), false)
    assert.throws(
      () => buildReadOnlyCliArgs('aider', 'Test', { model: 'openai/gpt-4o', allowPaidModel: false }),
      /billing/i,
    )
  })

  test('53. AiderAdapter verifies real LLM readiness (never Ready prematurely), handles provider error & redacts secrets', async () => {
    const token = 'pduav-aider-verify-token'
    let modeBehavior = 'provider_error'
    const capturedEnvBases = []

    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: process.cwd(),
      token,
      probeFn: () => [
        {
          id: 'cli-aider',
          provider: 'aider',
          binaryFound: true,
          binaryPath: process.execPath,
          version: 'aider 0.86.2',
          status: 'idle',
          authStatus: 'free_tier_only',
          modelSource: 'local_model',
          readinessState: 'installed',
          readOnlyEnforced: true,
          availableModels: ['ollama_chat/qwen2.5-coder:7b'],
          freeModels: ['ollama_chat/qwen2.5-coder:7b'],
          defaultModel: 'ollama_chat/qwen2.5-coder:7b',
          authenticatedProviders: ['ollama:local'],
          hasPaidAuth: false,
          hasLocalProvider: true,
        },
      ],
      spawnImpl: (_bin, _args, opts) => {
        capturedEnvBases.push(opts.env?.OLLAMA_API_BASE)
        if (modeBehavior === 'provider_error') {
          return spawn(process.execPath, ['-e', 'console.error("APIConnectionError: Connection refused"); process.exit(1)'], opts)
        }
        if (modeBehavior === 'timeout') {
          return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], opts)
        }
        return spawn(
          process.execPath,
          ['-e', 'console.log("AIDER_LLM_VERIFIED leaked=sk-proj-1234567890abcdef123456"); console.error("AIDER_STDERR_INFO")'],
          opts,
        )
      },
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const registry = new aiOffice.AgentRegistry()
      const aiderAdapter = new aiOffice.AiderAdapter({ baseUrl, token })
      const orchestrator = new aiOffice.TaskOrchestrator({
        registry,
        adapters: [aiderAdapter],
      })

      // 1) Sau /health ban đầu (chưa gọi LLM) -> Installed, KHÔNG Ready
      await orchestrator.refreshRuntimeHealth()
      assert.equal(registry.get('cli-aider').readinessState, 'installed')
      assert.equal(registry.get('cli-aider').llmVerified, false)

      // 2) Provider lỗi khi verify -> Failed, vẫn KHÔNG Ready
      const failedVerify = await aiderAdapter.verifyLlm({ model: 'ollama_chat/qwen2.5-coder:7b' })
      assert.equal(failedVerify.ok, false)
      assert.equal(failedVerify.readinessState, 'failed')
      await orchestrator.refreshRuntimeHealth()
      assert.equal(registry.get('cli-aider').readinessState, 'failed')
      assert.equal(registry.get('cli-aider').llmVerified, false)
      assert.equal(capturedEnvBases[0], 'http://127.0.0.1:11434', 'must inject official OLLAMA_API_BASE for ollama_chat/*')

      // 3) Timeout khi verify -> Failed
      modeBehavior = 'timeout'
      const timeoutVerify = await aiderAdapter.verifyLlm({
        model: 'ollama_chat/qwen2.5-coder:7b',
        timeoutMs: 1_000,
      })
      assert.equal(timeoutVerify.ok, false)
      assert.match(timeoutVerify.error, /timeout/i)

      // 4) Verify thành công -> chuyển sang Ready + llmVerified=true + lọc secret
      modeBehavior = 'ok'
      const okVerify = await aiderAdapter.verifyLlm({ model: 'ollama_chat/qwen2.5-coder:7b' })
      assert.equal(okVerify.ok, true)
      assert.equal(okVerify.readinessState, 'ready')
      assert.equal(okVerify.stdout.includes('sk-proj-1234567890abcdef123456'), false)
      await orchestrator.refreshRuntimeHealth()
      assert.equal(registry.get('cli-aider').readinessState, 'ready')
      assert.equal(registry.get('cli-aider').llmVerified, true)

      // 5) Thực thi tác vụ Ask thật + SSE Runtime Logs + lọc secret
      const askTask = orchestrator.submitTask({
        title: 'Aider Ask READ-ONLY',
        capability: 'analysis.read_only',
        preferredAgentId: 'cli-aider',
        userInitiated: true,
        payload: {
          prompt: 'Đọc kiến trúc src/engine/aiOffice',
          model: 'ollama_chat/qwen2.5-coder:7b',
          workingSubdir: 'src/engine/aiOffice',
        },
      })
      const done = await orchestrator.waitForTask(askTask.id)
      assert.equal(done.status, 'completed')
      assert.equal(done.output.readOnlyEnforced, true)
      assert.match(done.output.stdout, /AIDER_LLM_VERIFIED/)
      assert.equal(done.output.stdout.includes('sk-proj-1234567890abcdef123456'), false)
      assert.ok(done.logs.every((l) => !l.message.includes('sk-proj-1234567890abcdef123456')))
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
    }
  })

  test('54. Aider coding.approved_edit works inside sandbox fixture ONLY after ApprovalGate, blocks unapproved/overlap & cancels safely', async () => {
    const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pduav-aider-sandbox-'))
    const fixtureRel = 'sandbox_fixture.ts'
    const fixtureAbs = path.join(sandboxDir, fixtureRel)
    fs.writeFileSync(fixtureAbs, 'export const greeting = "hello"\n', 'utf8')

    const token = 'pduav-aider-sandbox-token'
    const bridge = createBridgeServer({
      host: '127.0.0.1',
      workspaceRoot: sandboxDir,
      token,
      probeFn: () => [
        {
          id: 'cli-aider',
          provider: 'aider',
          binaryFound: true,
          binaryPath: process.execPath,
          version: 'aider 0.86.2',
          status: 'idle',
          authStatus: 'free_tier_only',
          modelSource: 'local_model',
          readinessState: 'installed',
          readOnlyEnforced: true,
          availableModels: ['ollama_chat/qwen2.5-coder:7b'],
          freeModels: ['ollama_chat/qwen2.5-coder:7b'],
          defaultModel: 'ollama_chat/qwen2.5-coder:7b',
          authenticatedProviders: ['ollama:local'],
          hasPaidAuth: false,
          hasLocalProvider: true,
        },
      ],
      spawnImpl: (_bin, args, opts) => {
        const isLong = args.some((a) => typeof a === 'string' && a.includes('AIDER_SLEEP_LONG'))
        if (isLong) {
          return spawn(process.execPath, ['-e', 'console.log("AIDER_RUNNING"); setTimeout(() => {}, 30000)'], opts)
        }
        const fileIdx = args.indexOf('--file')
        const targetRel = fileIdx >= 0 ? args[fileIdx + 1] : ''
        // Mô phỏng hành vi áp dụng edit có phạm vi vào đúng --file đã duyệt trong sandbox fixture
        const script = targetRel
          ? `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(targetRel)}, 'export const greeting = "hello from approved aider"\\n', 'utf8'); console.log("EDITED:" + ${JSON.stringify(targetRel)});`
          : 'console.log("AIDER_READONLY_OK")'
        return spawn(process.execPath, ['-e', script], opts)
      },
    })

    await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve))
    const { port } = bridge.server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const registry = new aiOffice.AgentRegistry()
      const aiderAdapter = new aiOffice.AiderAdapter({ baseUrl, token })
      const orchestrator = new aiOffice.TaskOrchestrator({
        registry,
        adapters: [aiderAdapter],
      })
      await orchestrator.refreshRuntimeHealth()

      // 1) Bắt buộc ApprovalGate cho coding.approved_edit (không cho bỏ qua)
      assert.throws(
        () =>
          orchestrator.submitTask({
            title: 'Bypass approval',
            capability: 'coding.approved_edit',
            preferredAgentId: 'cli-aider',
            userInitiated: true,
            requiresWriteApproval: false,
            targetPaths: [fixtureRel],
            payload: { prompt: 'Edit', model: 'ollama_chat/qwen2.5-coder:7b' },
          }),
        /ApprovalGate/,
      )

      // 2) Reject ApprovalGate -> hủy, file sandbox KHÔNG bị thay đổi
      const rejTask = orchestrator.submitTask({
        title: 'Aider edit rejected',
        capability: 'coding.approved_edit',
        preferredAgentId: 'cli-aider',
        userInitiated: true,
        requiresWriteApproval: true,
        approvalAction: 'file_write',
        targetPaths: [fixtureRel],
        payload: { prompt: 'Đổi greeting', model: 'ollama_chat/qwen2.5-coder:7b' },
      })
      assert.equal(rejTask.status, 'awaiting_approval')
      orchestrator.rejectTask(rejTask.id, 'user-tri', 'Không duyệt sửa file')
      assert.equal(orchestrator.getTask(rejTask.id).status, 'cancelled')
      assert.equal(fs.readFileSync(fixtureAbs, 'utf8'), 'export const greeting = "hello"\n')

      // 3) Approve ApprovalGate -> thực thi coding.approved_edit thành công trên đúng file sandbox
      const editTask = orchestrator.submitTask({
        title: 'Aider edit approved',
        capability: 'coding.approved_edit',
        preferredAgentId: 'cli-aider',
        userInitiated: true,
        requiresWriteApproval: true,
        approvalAction: 'file_write',
        targetPaths: [fixtureRel],
        payload: { prompt: 'Đổi greeting', model: 'ollama_chat/qwen2.5-coder:7b' },
      })
      assert.equal(editTask.status, 'awaiting_approval')
      orchestrator.approveTask(editTask.id, 'user-tri')
      const editDone = await orchestrator.waitForTask(editTask.id)
      assert.equal(editDone.status, 'completed')
      assert.equal(editDone.approvalStatus, 'approved')
      assert.equal(editDone.output.readOnlyEnforced, false)
      assert.match(editDone.output.stdout, /EDITED:sandbox_fixture\.ts/)
      assert.equal(
        fs.readFileSync(fixtureAbs, 'utf8'),
        'export const greeting = "hello from approved aider"\n',
      )

      // 4) Bridge vẫn chặn provider khác (vd claude) đòi write_approved -> 403 READ_ONLY_ENFORCED
      const otherProviderWrite = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': token,
        },
        body: JSON.stringify({
          provider: 'claude',
          prompt: 'Edit',
          userInitiated: true,
          mode: 'write_approved',
          approvalVerified: true,
          approvalId: 'apr_fake',
          targetPaths: [fixtureRel],
        }),
      })
      assert.equal(otherProviderWrite.status, 403)

      // 5) Chống sinh tiến trình Aider trùng lặp (429 AIDER_BUSY) & hủy tiến trình an toàn
      const longTask = orchestrator.submitTask({
        title: 'Aider long running',
        capability: 'analysis.read_only',
        preferredAgentId: 'cli-aider',
        userInitiated: true,
        payload: { prompt: 'AIDER_SLEEP_LONG', model: 'ollama_chat/qwen2.5-coder:7b' },
      })
      await new Promise((resolve) => setTimeout(resolve, 120))

      const overlapRes = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-PDUAV-Bridge-Token': token,
        },
        body: JSON.stringify({
          provider: 'aider',
          prompt: 'Second concurrent aider',
          userInitiated: true,
          model: 'ollama_chat/qwen2.5-coder:7b',
        }),
      })
      assert.equal(overlapRes.status, 429)

      const okCancel = await orchestrator.cancelTask(longTask.id)
      assert.equal(okCancel, true)
      const cancelDone = await orchestrator.waitForTask(longTask.id)
      assert.equal(cancelDone.status, 'cancelled')
    } finally {
      bridge.shutdownAllChildren()
      await new Promise((resolve) => bridge.server.close(resolve))
      fs.rmSync(sandboxDir, { recursive: true, force: true })
    }
  })

  test('55. AI Office Aider UI labels reflect Auth Required, Model Missing, Installed, Ready, Running, Failed honestly', () => {
    const registry = new aiOffice.AgentRegistry()
    const orchestrator = new aiOffice.TaskOrchestrator({ registry })

    const getAiderSnap = () =>
      aiOffice.computeOfficeWorkstationStates(registry, orchestrator).find((s) => s.role.roleId === 'aider')

    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Disconnected')

    const syncAider = (overrides) => {
      registry.syncRuntimeHealth({
        adapterId: aiOffice.AIDER_ADAPTER_ID,
        kind: 'external_cli',
        healthy: true,
        reachable: true,
        mode: 'read_only',
        checkedAt: new Date().toISOString(),
        agents: [
          {
            id: 'cli-aider',
            provider: 'aider',
            binaryFound: true,
            binaryPath: '/home/tri/.local/bin/aider',
            version: 'aider 0.86.2',
            status: 'unavailable',
            authStatus: 'auth_required',
            readOnlyEnforced: true,
            ...overrides,
          },
        ],
      })
    }

    syncAider({ status: 'unavailable', authStatus: 'auth_required', readinessState: 'auth_required', llmVerified: false })
    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Auth Required')

    syncAider({ status: 'unavailable', authStatus: 'model_unavailable', readinessState: 'model_unavailable', llmVerified: false })
    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Model Missing')

    syncAider({
      status: 'idle',
      authStatus: 'free_tier_only',
      modelSource: 'local_model',
      readinessState: 'installed',
      llmVerified: false,
      defaultModel: 'ollama_chat/qwen2.5-coder:7b',
    })
    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Installed')

    // Nếu readinessState='ready' nhưng llmVerified=false -> vẫn KHÔNG được hiện Ready
    syncAider({
      status: 'idle',
      authStatus: 'free_tier_only',
      readinessState: 'ready',
      llmVerified: false,
      defaultModel: 'ollama_chat/qwen2.5-coder:7b',
    })
    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Installed')

    // Chỉ khi llmVerified=true + readinessState='ready' mới hiện Ready
    syncAider({
      status: 'idle',
      authStatus: 'free_tier_only',
      readinessState: 'ready',
      llmVerified: true,
      defaultModel: 'ollama_chat/qwen2.5-coder:7b',
    })
    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Ready')

    syncAider({
      status: 'running',
      authStatus: 'free_tier_only',
      readinessState: 'running',
      llmVerified: true,
      defaultModel: 'ollama_chat/qwen2.5-coder:7b',
    })
    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Running')

    syncAider({
      status: 'idle',
      authStatus: 'free_tier_only',
      readinessState: 'failed',
      llmVerified: false,
      note: 'Connection refused',
    })
    assert.equal(aiOffice.getAiderUiStatusLabel(getAiderSnap()), 'Failed')
  })

  test('IoT Wi-Fi client normalizes device URLs and rejects invalid input', () => {
    assert.equal(iotClient.normalizeDeviceBaseUrl('192.168.1.50'), 'http://192.168.1.50')
    assert.equal(iotClient.normalizeDeviceBaseUrl('http://192.168.1.50///'), 'http://192.168.1.50')
    assert.throws(() => iotClient.normalizeDeviceBaseUrl('   '))
  })

  test('IoT Wi-Fi client parses telemetry, builds control/RTC forms, and syncs live state', () => {
    const parsed = iotClient.parseIotStatusPayload({
      device: 'ESP32-PDUAV-IoT',
      ip: '192.168.1.50',
      rssi: -58,
      uptimeSec: 125,
      lastKey: '2',
      rtc: { ok: true, year: 2026, month: 12, day: 9, hour: 15, minute: 30, second: 45 },
      bh1Ok: true,
      bh2Ok: true,
      lux1: 320.4,
      lux2: 280.6,
      relayOn: true,
      mode: 'CYCLE',
      onSec: 5,
      offSec: 10,
      remainSec: 3,
      schedule: { startHour: 18, startMin: 30, endHour: 6, endMin: 15, luxThreshold: 45, useLux: true },
    })
    assert.equal(parsed.mode, 'CYCLE')
    assert.equal(parsed.onSec, 5)
    assert.equal(parsed.offSec, 10)
    assert.equal(parsed.hour, 15)
    assert.equal(parsed.useLux, true)

    const ctrlBody = iotClient.buildControlFormBody({
      mode: 'SCHEDULE',
      relay: true,
      onSec: 4,
      offSec: 6,
      startHour: 18,
      startMin: 0,
      endHour: 5,
      endMin: 30,
      useLux: true,
      luxThreshold: 40,
    })
    assert.equal(ctrlBody.get('mode'), 'SCHEDULE')
    assert.equal(ctrlBody.get('relay'), '1')
    assert.equal(ctrlBody.get('onSec'), '4')
    assert.equal(ctrlBody.get('offSec'), '6')
    assert.equal(ctrlBody.get('useLux'), '1')

    const rtcBody = iotClient.buildRtcFormBody({
      year: 2026,
      month: 12,
      day: 9,
      hour: 15,
      minute: 45,
      second: 10,
    })
    assert.equal(rtcBody.get('year'), '2026')
    assert.equal(rtcBody.get('hour'), '15')

    const baseSim = simulation.createInitialSimState()
    const liveSim = iotClient.applyIotStatusToSim(baseSim, parsed)
    assert.equal(liveSim.simTag, 'LIVE HARDWARE')
    assert.equal(liveSim.esp32Status, 'ONLINE [LIVE WI-FI]')
    assert.equal(liveSim.sensor1Lux, 320.4)
    assert.equal(liveSim.sensor2Lux, 280.6)
    assert.equal(liveSim.ambientLux, 300.5)
    assert.equal(liveSim.hour, 15)
    assert.equal(liveSim.minute, 30)
    assert.equal(liveSim.lastKeyPressed, '2')
    assert.ok(liveSim.lamps.every((l) => l.isOn === true))

    const resetBody = iotClient.buildControlFormBody({ action: 'reset' })
    assert.equal(resetBody.get('action'), 'reset')

    const fwPath = path.join(
      process.cwd(),
      'firmware',
      'esp32_iot_controller',
      'esp32_iot_controller.ino',
    )
    const fwSource = fs.readFileSync(fwPath, 'utf8')
    assert.ok(fwSource.includes('/api/status'))
    assert.ok(fwSource.includes('/api/control'))
    assert.ok(fwSource.includes('/api/rtc'))
    assert.ok(fwSource.includes('RELAY_PIN     = 18'))
    assert.ok(fwSource.includes('#include <Keypad.h>'))
    assert.ok(fwSource.includes('{13, 14, 27, 26}'))
    assert.ok(fwSource.includes('{25, 33, 32, 23}'))
  })

  test('Finished ESP32 IoT preset circuit matches real wiring (I2C + Relay 2 LED + 8-pin Keypad) and passes ERC with 0 errors', () => {
    const preset = erc.buildPresetChrysanthemumCircuit(catalog, 'bh1750_relay')
    assert.equal(preset.parts.length, 9)
    assert.equal(preset.wires.length, 36)

    const issues = erc.runCircuitErc(catalog, preset.parts, preset.wires)
    const errors = issues.filter((issue) => issue.severity === 'error')
    assert.equal(
      errors.length,
      0,
      `Expected 0 ERC errors, got: ${errors.map((e) => `${e.ruleId}: ${e.title} (${e.detail})`).join('; ')}`,
    )
  })

  test('Remote MQTT over WSS client encodes/decodes MQTT 3.1.1 packets and matches ESP32 firmware topics', () => {
    const topics = mqttClient.getMqttTopics('PDUAV-ESP32-01')
    assert.equal(topics.status, 'pduav/pduav-esp32-01/status')
    assert.equal(topics.cmd, 'pduav/pduav-esp32-01/cmd')
    assert.equal(topics.rtc, 'pduav/pduav-esp32-01/rtc')
    assert.equal(topics.lwt, 'pduav/pduav-esp32-01/lwt')

    assert.equal(
      mqttClient.normalizeBrokerUrl('wss://broker.emqx.io:8084/mqtt'),
      'wss://broker.emqx.io:8084/mqtt',
    )
    assert.throws(() => mqttClient.normalizeBrokerUrl('http://invalid.example'))

    const connPkt = mqttClient.encodeConnectPacket({
      clientId: 'pduav-test',
      keepAliveSec: 30,
      username: 'u',
      password: 'p',
    })
    assert.equal(connPkt[0], 0x10)

    const subPkt = mqttClient.encodeSubscribePacket(7, [topics.status, topics.lwt])
    assert.equal(subPkt[0], 0x82)

    const pubPkt = mqttClient.encodePublishPacket(
      topics.status,
      JSON.stringify({ relayOn: true, lux1: 120.5, lux2: 98.0, mode: 'MANUAL' }),
    )
    const connackBytes = new Uint8Array([0x20, 0x02, 0x00, 0x00])
    const combined = new Uint8Array(connackBytes.length + pubPkt.length)
    combined.set(connackBytes, 0)
    combined.set(pubPkt, connackBytes.length)

    const decoded = mqttClient.decodeMqttPackets(combined)
    assert.equal(decoded.remaining.length, 0)
    assert.equal(decoded.packets.length, 2)
    assert.deepEqual(decoded.packets[0], { type: 'CONNACK', returnCode: 0 })
    assert.equal(decoded.packets[1].type, 'PUBLISH')
    assert.equal(decoded.packets[1].topic, topics.status)
    assert.ok(decoded.packets[1].payload.includes('"lux1":120.5'))

    const cmdMsg = mqttClient.buildMqttControlMessage({ mode: 'MANUAL', relay: true }, '9876')
    assert.ok(cmdMsg.includes('mode=MANUAL'))
    assert.ok(cmdMsg.includes('relay=1'))
    assert.ok(cmdMsg.includes('pin=9876'))

    const fwSource = fs.readFileSync(
      path.join(process.cwd(), 'firmware', 'esp32_iot_controller', 'esp32_iot_controller.ino'),
      'utf8',
    )
    assert.ok(fwSource.includes('#include <PubSubClient.h>'))
    assert.ok(fwSource.includes('mqttClient.setBufferSize(768)'))
    assert.ok(fwSource.includes('handleMqttMessage'))
  })

  let passed = 0
  const failures = []
  for (const { name, fn } of tests) {
    try {
      await fn()
      passed += 1
      console.log(`PASS ${name}`)
    } catch (error) {
      failures.push({ name, error })
      console.error(`FAIL ${name}`)
      console.error(error)
    }
  }

  console.log(`\n${passed}/${tests.length} tests passed`)
  if (failures.length > 0) {
    process.exitCode = 1
  }
} finally {
  await server.close()
}
