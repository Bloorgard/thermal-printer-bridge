import CoreBluetooth
import Foundation

let args = CommandLine.arguments
let filePath = value(after: "--file") ?? ""
let nameFilter = value(after: "--name") ?? "Mifa_A20"
let idFilter = value(after: "--id") ?? ""
let printerProtocol = value(after: "--protocol") ?? "mifa"
let preferredServiceUUIDs = printerProtocol == "printmaster"
  ? ["FF00", "E7810A71-73AE-499D-8C15-FAA9AEF0C3F2", "49535343-FE7D-4AE5-8FA9-9FAFD205E455"].map { CBUUID(string: $0) }
  : ["AE30", "AF30", "FFC0", "FDC2", "FFE0"].map { CBUUID(string: $0) }
let writeUUID = CBUUID(string: printerProtocol == "printmaster" ? "FF02" : "AE01")
let chunkSize = Int(value(after: "--chunk-size") ?? "60") ?? 60
let chunkPauseMs = Int(value(after: "--chunk-pause") ?? "18") ?? 18
let rowPauseMs = Int(value(after: "--row-pause") ?? "16") ?? 16
let batchRows = Int(value(after: "--batch-rows") ?? "48") ?? 48
let batchPauseMs = Int(value(after: "--batch-pause") ?? "420") ?? 420
let timeoutSeconds = Double(value(after: "--timeout") ?? "45") ?? 45
let lingerMs = Int(value(after: "--linger-ms") ?? (printerProtocol == "printmaster" ? "2000" : "0")) ?? 0
let verbose = args.contains("--verbose")
let forceWriteResponse = args.contains("--write-response")
let scanMode = args.contains("--scan")

let payload: Data
if scanMode {
  payload = Data()
} else if !filePath.isEmpty, let data = try? Data(contentsOf: URL(fileURLWithPath: filePath)) {
  payload = data
} else {
  fail("usage: swift tools/ble-send.swift --file /tmp/job.bin [--name Mifa_A20] | --scan [--timeout 8]")
}

final class Sender: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  let payload: Data
  let nameFilter: String
  let idFilter: String
  let preferredServiceUUIDs: [CBUUID]
  let printerProtocol: String
  let chunkSize: Int
  let chunkPauseMs: Int
  let rowPauseMs: Int
  let batchRows: Int
  let batchPauseMs: Int
  var central: CBCentralManager!
  var peripheral: CBPeripheral?
  var writeCharacteristic: CBCharacteristic?
  var readableCharacteristics = [CBCharacteristic]()
  var writeType: CBCharacteristicWriteType = .withoutResponse
  var offset = 0
  var rowsSent = 0
  var nextDelayMs = 0
  var activePacketEnd = 0
  var activeCommand: UInt8?
  var sendScheduled = false
  var waitingForReady = false
  var waitingForCredit = false
  var usesFlowControl = false
  var credits = 0
  var writeInFlight = false
  var completionScheduled = false
  var discovered = Set<UUID>()

  init(payload: Data, nameFilter: String, idFilter: String, preferredServiceUUIDs: [CBUUID], printerProtocol: String, chunkSize: Int, chunkPauseMs: Int, rowPauseMs: Int, batchRows: Int, batchPauseMs: Int) {
    self.payload = payload
    self.nameFilter = nameFilter
    self.idFilter = idFilter
    self.preferredServiceUUIDs = preferredServiceUUIDs
    self.printerProtocol = printerProtocol
    self.chunkSize = chunkSize
    self.chunkPauseMs = chunkPauseMs
    self.rowPauseMs = rowPauseMs
    self.batchRows = batchRows
    self.batchPauseMs = batchPauseMs
    super.init()
    central = CBCentralManager(delegate: self, queue: DispatchQueue.main)
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central.state == .poweredOn else {
      if central.state != .unknown && central.state != .resetting {
        fail("Bluetooth is not powered on: \(central.state.rawValue)")
      }
      return
    }
    for peripheral in central.retrieveConnectedPeripherals(withServices: preferredServiceUUIDs) {
      let candidateName = peripheral.name ?? ""
      if verbose {
        warn("connected name=\(candidateName.isEmpty ? "<empty>" : candidateName) id=\(peripheral.identifier.uuidString)")
      }
      if matches(peripheral: peripheral, candidateName: candidateName) {
        connect(peripheral: peripheral, candidateName: candidateName)
        return
      }
    }
    central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    let advertisedName = advertisementData[CBAdvertisementDataLocalNameKey] as? String
    let candidateName = peripheral.name ?? advertisedName ?? ""
    if verbose && !discovered.contains(peripheral.identifier) {
      discovered.insert(peripheral.identifier)
      let serviceList = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
        .map { $0.uuidString }
        .joined(separator: ",")
      let manufacturer = (advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data).map(hex) ?? ""
      let serviceData = (advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data] ?? [:])
        .map { "\($0.key.uuidString)=\(hex($0.value))" }
        .joined(separator: ",")
      warn("discovered name=\(candidateName.isEmpty ? "<empty>" : candidateName) id=\(peripheral.identifier.uuidString) rssi=\(RSSI) services=\(serviceList) manufacturer=\(manufacturer) serviceData=\(serviceData)")
    }
    guard matches(peripheral: peripheral, candidateName: candidateName) else { return }
    connect(peripheral: peripheral, candidateName: candidateName)
  }

  func matches(peripheral: CBPeripheral, candidateName: String) -> Bool {
    if !idFilter.isEmpty {
      return peripheral.identifier.uuidString.localizedCaseInsensitiveCompare(idFilter) == .orderedSame
    }
    return nameFilter.isEmpty || candidateName.localizedCaseInsensitiveContains(nameFilter)
  }

  func connect(peripheral: CBPeripheral, candidateName: String) {
    if verbose {
      warn("connecting name=\(candidateName.isEmpty ? "<empty>" : candidateName) id=\(peripheral.identifier.uuidString)")
    }
    if self.peripheral != nil { return }
    self.peripheral = peripheral
    peripheral.delegate = self
    central.stopScan()
    central.connect(peripheral, options: nil)
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    peripheral.discoverServices(nil)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    if let error { fail("discover services: \(error.localizedDescription)") }
    if verbose {
      let services = (peripheral.services ?? []).map { $0.uuid.uuidString }.joined(separator: ",")
      warn("services \(services)")
    }
    guard let service = peripheral.services?.first(where: { preferredServiceUUIDs.contains($0.uuid) }) else {
      fail("BLE service for \(printerProtocol) protocol not found")
    }
    peripheral.discoverCharacteristics(nil, for: service)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    if let error { fail("discover characteristics: \(error.localizedDescription)") }
    if verbose {
      for characteristic in service.characteristics ?? [] {
        warn("characteristic \(characteristic.uuid.uuidString) properties=\(propertyDescription(characteristic.properties))")
      }
    }
    readableCharacteristics = (service.characteristics ?? []).filter { $0.properties.contains(.read) }
    guard let characteristic = service.characteristics?.first(where: { $0.uuid == writeUUID })
      ?? service.characteristics?.first(where: { $0.properties.contains(.writeWithoutResponse) })
      ?? service.characteristics?.first(where: { $0.properties.contains(.write) }) else {
      fail("write characteristic not found")
    }
    writeCharacteristic = characteristic
    writeType = !forceWriteResponse && characteristic.properties.contains(.writeWithoutResponse) ? .withoutResponse : .withResponse
    usesFlowControl = printerProtocol == "printmaster"
      && (service.characteristics ?? []).contains(where: { $0.uuid == CBUUID(string: "FF03") })
    for characteristic in service.characteristics ?? [] where characteristic.properties.contains(.notify) {
      peripheral.setNotifyValue(true, for: characteristic)
    }
    for characteristic in readableCharacteristics {
      peripheral.readValue(for: characteristic)
    }
    if usesFlowControl {
      waitingForCredit = true
    } else {
      sendNext()
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    if let error {
      if verbose { warn("read/notify \(characteristic.uuid.uuidString) error=\(error.localizedDescription)") }
      return
    }
    if verbose, let value = characteristic.value {
      warn("read/notify \(characteristic.uuid.uuidString) value=\(hex(value))")
    }
    if printerProtocol == "printmaster", characteristic.uuid == CBUUID(string: "FF03"), let value = characteristic.value, value.count >= 2 {
      if value[0] == 0x01 {
        credits += Int(value[1])
        if waitingForCredit && !writeInFlight {
          waitingForCredit = false
          sendNext()
        }
      }
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
    if let error { fail("write: \(error.localizedDescription)") }
    writeInFlight = false
    if writeType == .withResponse {
      scheduleNext(after: nextDelayMs)
    }
  }

  func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
    if sendScheduled {
      return
    }
    if waitingForReady {
      waitingForReady = false
      sendNext()
    }
  }

  func sendNext() {
    guard let peripheral, let writeCharacteristic else { return }
    if writeInFlight { return }
    if offset >= payload.count {
      if completionScheduled { return }
      completionScheduled = true
      DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(lingerMs)) {
        self.central.cancelPeripheralConnection(peripheral)
        print("sent \(self.payload.count) bytes to \(peripheral.name ?? "BLE printer")")
        exit(0)
      }
      return
    }

    if writeType == .withoutResponse && !peripheral.canSendWriteWithoutResponse {
      waitingForReady = true
      return
    }

    if usesFlowControl && credits <= 0 {
      waitingForCredit = true
      return
    }

    if offset >= activePacketEnd {
      activePacketEnd = printerProtocol == "mifa" ? (mifaPacketEnd(at: offset) ?? payload.count) : payload.count
      activeCommand = printerProtocol == "mifa" ? mifaCommand(at: offset) : nil
    }

    let packetEnd = activePacketEnd
    let end = min(offset + chunkSize, packetEnd)
    if usesFlowControl { credits -= 1 }
    if writeType == .withResponse { writeInFlight = true }
    peripheral.writeValue(payload.subdata(in: offset..<end), for: writeCharacteristic, type: writeType)
    offset = end
    nextDelayMs = chunkPauseMs

    if offset >= packetEnd {
      if activeCommand == 0xa2 {
        rowsSent += 1
        nextDelayMs += rowPauseMs
        if batchRows > 0 && rowsSent % batchRows == 0 {
          nextDelayMs += batchPauseMs
        }
      }
      activePacketEnd = 0
      activeCommand = nil
    }

    if writeType == .withoutResponse {
      scheduleNext(after: nextDelayMs)
    }
  }

  func scheduleNext(after delayMs: Int) {
    if sendScheduled {
      return
    }
    sendScheduled = true
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delayMs)) {
      self.sendScheduled = false
      self.sendNext()
    }
  }

  func mifaCommand(at index: Int) -> UInt8? {
    guard index + 2 < payload.count, payload[index] == 0x51, payload[index + 1] == 0x78 else {
      return nil
    }
    return payload[index + 2]
  }

  func mifaPacketEnd(at index: Int) -> Int? {
    guard index + 7 < payload.count, payload[index] == 0x51, payload[index + 1] == 0x78 else {
      return nil
    }
    let length = Int(payload[index + 4]) | (Int(payload[index + 5]) << 8)
    let end = index + 2 + 1 + 1 + 2 + length + 1 + 1
    return end <= payload.count ? end : nil
  }
}

final class Scanner: NSObject, CBCentralManagerDelegate {
  var central: CBCentralManager!
  var seen = [UUID: (name: String, rssi: Int)]()

  override init() {
    super.init()
    central = CBCentralManager(delegate: self, queue: DispatchQueue.main)
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central.state == .poweredOn else {
      if central.state != .unknown && central.state != .resetting {
        fail("Bluetooth is not powered on: \(central.state.rawValue)")
      }
      return
    }
    central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    let name = peripheral.name ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? ""
    guard !name.isEmpty else { return }
    seen[peripheral.identifier] = (name, RSSI.intValue)
  }

  func printResults() {
    for (id, info) in seen {
      let escaped = info.name
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "\"", with: "\\\"")
      print("{\"name\":\"\(escaped)\",\"id\":\"\(id.uuidString)\",\"rssi\":\(info.rssi)}")
    }
  }
}

let sender: Sender? = scanMode ? nil : Sender(
  payload: payload,
  nameFilter: nameFilter,
  idFilter: idFilter,
  preferredServiceUUIDs: preferredServiceUUIDs,
  printerProtocol: printerProtocol,
  chunkSize: chunkSize,
  chunkPauseMs: chunkPauseMs,
  rowPauseMs: rowPauseMs,
  batchRows: batchRows,
  batchPauseMs: batchPauseMs
)
let scanner: Scanner? = scanMode ? Scanner() : nil
_ = sender

DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSeconds) {
  if let scanner {
    scanner.central.stopScan()
    scanner.printResults()
    exit(0)
  }
  fail("BLE send timed out")
}
RunLoop.main.run()

func value(after flag: String) -> String? {
  guard let index = args.firstIndex(of: flag), args.indices.contains(index + 1) else {
    return nil
  }
  return args[index + 1]
}

func fail(_ message: String) -> Never {
  warn(message)
  exit(1)
}

func warn(_ message: String) {
  FileHandle.standardError.write(Data((message + "\n").utf8))
}

func propertyDescription(_ properties: CBCharacteristicProperties) -> String {
  var names = [String]()
  if properties.contains(.read) { names.append("read") }
  if properties.contains(.write) { names.append("write") }
  if properties.contains(.writeWithoutResponse) { names.append("writeWithoutResponse") }
  if properties.contains(.notify) { names.append("notify") }
  if properties.contains(.indicate) { names.append("indicate") }
  return names.joined(separator: "|")
}

func hex(_ data: Data) -> String {
  data.map { String(format: "%02x", $0) }.joined()
}
