import CryptoKit
import Darwin
import Foundation

private let fm = FileManager.default
private let home = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
  .resolvingSymlinksInPath()
private let node = CommandLine.arguments[2]
private let host = "host_test01"
private let data = home.appendingPathComponent(".omnyo-machines/server.example")
private let label = "app.omnyo.host-daemon.server-example-\(host)"
private let file = home.appendingPathComponent("Library/LaunchAgents/\(label).plist")
private let dist = data.appendingPathComponent("npm/lib/node_modules/omnyo-app/dist")
private let entry = dist.appendingPathComponent("omnyo-app.js")
private let launcher = data.appendingPathComponent("npm/bin/omnyo-app")
private let args = [
  node, launcher.path, "host-daemon", "--auto-update", "--host-daemon-port", "38888",
  "--server-url", "https://server.example",
]
private let base: [String: Any] = [
  "Label": label, "ProgramArguments": args, "RunAtLoad": true, "KeepAlive": true,
  "EnvironmentVariables": [
    "OMNYO_DATA_DIR": data.path, "OMNYO_APP_NPM_PREFIX": data.path + "/npm",
  ],
  "StandardOutPath": data.path + "/logs/launchd.log",
  "StandardErrorPath": data.path + "/logs/launchd.log",
]

private func expectFailure(_ name: String, _ block: () throws -> Void) {
  do {
    try block()
    fatalError("Expected refusal for \(name)")
  } catch is WorkerError { print("Refused \(name)") } catch {
    fatalError("Unexpected error for \(name): \(error)")
  }
}

private func save(_ plist: [String: Any]) throws {
  try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0).write(
    to: file)
}

private func load() throws -> Service { try Service(home: home, host: host) }

private func installRuntime(_ code: String) throws {
  let source = Data(code.utf8)
  try source.write(to: entry)
  let sha = SHA256.hash(data: source).map { String(format: "%02x", $0) }.joined()
  let identity = ["files": [["path": "dist/omnyo-app.js", "sha256": sha]]]
  try JSONSerialization.data(withJSONObject: identity).write(
    to: dist.appendingPathComponent("runtime-identity.json"))
}

private func check() throws {
  for directory in [file.deletingLastPathComponent(), dist, launcher.deletingLastPathComponent()] {
    try fm.createDirectory(at: directory, withIntermediateDirectories: true)
  }
  try fm.createSymbolicLink(at: launcher, withDestinationURL: entry)
  try Data((host + "\n").utf8).write(to: data.appendingPathComponent("host-id"))
  try Data("38888\n".utf8).write(to: data.appendingPathComponent("host-daemon-port"))
  try Data(#"{"serverUrl":"https://server.example/"}"#.utf8).write(
    to: data.appendingPathComponent("config.json"))
  try installRuntime(
    """
    const assert = require("node:assert/strict")
    assert.equal(process.env.OMNYO_MACOS_APP_BUNDLE, "/Applications/OmnyoWorker.app")
    assert.equal(process.env.OMNYO_APP_NPM_PREFIX, process.env.OMNYO_DATA_DIR + "/npm")
    assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined)
    assert.equal(process.env.NODE_OPTIONS, undefined)
    assert.deepEqual(process.argv.slice(2), ["host-daemon", "--auto-update", "--host-daemon-port", "38888", "--server-url", "https://server.example"])
    process.exit(23)
    """)
  try save(base)
  let original = try load()
  try original.configure(.attached)
  let attached = try load()
  precondition(attached.mode == .attached && attached.arguments == args)
  let xml = String(decoding: attached.original, as: UTF8.self)
  precondition(xml.contains("<key>OMNYO_DATA_DIR</key><string>\(data.path)</string>"))
  try attached.configure(.attached)
  let again = try load()
  precondition(again.original == attached.original)
  let launch = [dist.appendingPathComponent("launchd-supervisor.mjs").path, "--"] + args
  try attached.authorizeLaunch(args: launch, root: data.path)
  expectFailure("changed launch arguments") {
    try attached.authorizeLaunch(args: launch + ["--eval"], root: data.path)
  }
  expectFailure("wrong launch profile") {
    try attached.authorizeLaunch(args: launch, root: home.path)
  }
  setenv("NODE_OPTIONS", "--bad-option", 1)
  setenv("ELECTRON_RUN_AS_NODE", "1", 1)
  let first = try attached.run()
  precondition(first == 23)
  try installRuntime(
    """
    process.once("SIGTERM", () => process.exit(25))
    setTimeout(() => process.exit(26), 3000)
    process.kill(process.ppid, "SIGTERM")
    """)
  let stopped = try attached.run()
  precondition(stopped == 25)
  try installRuntime("process.exit(24)")
  let updated = try attached.run()
  precondition(updated == 24)
  try Data("process.exit(0)".utf8).write(to: entry)
  expectFailure("mismatched entry digest") { try attached.verifyRuntime() }
  try attached.configure(.standalone)
  let restored = try load()
  try restored.configure(.standalone)
  let plist =
    try PropertyListSerialization.propertyList(from: restored.original, format: nil)
    as? NSDictionary
  precondition(plist?.isEqual(to: base) == true)
  try installRuntime("process.exit(0)")
  var changed = base
  changed["ProgramArguments"] = ["/bin/sh"] + Array(args.dropFirst())
  try save(changed)
  expectFailure("substituted interpreter") { try load().configure(.attached) }
  changed["ProgramArguments"] = args + ["--extra"]
  try save(changed)
  expectFailure("additional argument") { _ = try load() }
  changed["ProgramArguments"] = Array(args.dropLast()) + ["https://other.example"]
  try save(changed)
  expectFailure("different coordinator") { try load().configure(.attached) }
  expectFailure("concurrent edit") { try restored.configure(.attached) }
  try save(base)
  try Data("host_another".utf8).write(to: data.appendingPathComponent("host-id"))
  expectFailure("wrong host") { _ = try load() }
  print("Worker launch, exit status, runtime update, attach and recovery passed.")
}

do { try check() } catch {
  FileHandle.standardError.write(Data("\(error)\n".utf8))
  exit(1)
}
