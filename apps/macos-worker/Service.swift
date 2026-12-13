import CryptoKit
import Darwin
import Foundation
import Security

struct WorkerError: Error, CustomStringConvertible {
  let description: String
  init(_ message: String) { description = message }
}

let bundlePath = "/Applications/OmnyoWorker.app"
let executable = bundlePath + "/Contents/MacOS/Omnyo"
let identifier = "dev.omnyo.worker"
private let prefix = "app.omnyo.host-daemon."
private let fm = FileManager.default

private func requireOwnedFile(_ file: URL) throws {
  let attributes = try fm.attributesOfItem(atPath: file.path)
  guard file.resolvingSymlinksInPath().path == file.path,
    attributes[.type] as? FileAttributeType == .typeRegular,
    attributes[.ownerAccountID] as? UInt32 == getuid(),
    let mode = attributes[.posixPermissions] as? Int, mode & 0o022 == 0
  else { throw WorkerError("Expected a regular file owned by the current user at \(file.path).") }
}

private func readField(_ file: URL) throws -> String {
  try requireOwnedFile(file)
  return try String(contentsOf: file, encoding: .utf8).trimmingCharacters(
    in: .whitespacesAndNewlines)
}

private func verifyNode(_ path: String) throws {
  var code: SecStaticCode?
  var requirement: SecRequirement?
  let flags = SecCSFlags()
  let rule =
    #"anchor apple generic and identifier "node" and certificate leaf[subject.OU] = "HX7739G8FX""#
  guard path.hasPrefix("/"), path.hasSuffix("/bin/node"),
    fm.isExecutableFile(atPath: path),
    SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, flags, &code) == errSecSuccess,
    let code,
    SecRequirementCreateWithString(rule as CFString, flags, &requirement) == errSecSuccess,
    let requirement,
    SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess
  else {
    throw WorkerError(
      "This worker needs an official Node.js distribution signed by the OpenJS Foundation.")
  }
}

private struct Runtime: Decodable {
  struct File: Decodable { let path, sha256: String }
  let files: [File]
}

struct Service {
  enum Mode { case standalone, attached }

  let file: URL
  let original: Data
  let data: URL
  let arguments: [String]
  let mode: Mode

  private let supervisor: String
  private let plist: [String: Any]

  static func hosts(home: URL) throws -> [String] {
    let directory = home.appendingPathComponent("Library/LaunchAgents")
    let names = try fm.contentsOfDirectory(atPath: directory.path)
    return names.filter { $0.hasPrefix(prefix) && $0.hasSuffix(".plist") }
  }

  init(home: URL, host: String) throws {
    guard host.range(of: #"^host_[a-zA-Z0-9_-]+$"#, options: .regularExpression) != nil
    else { throw WorkerError("Specify a machine ID starting with host_.") }
    let matches = try Self.hosts(home: home).filter { $0.hasSuffix("-\(host).plist") }
    guard matches.count == 1, let name = matches.first
    else { throw WorkerError("Expected exactly one installed launch agent for \(host).") }
    file = home.appendingPathComponent("Library/LaunchAgents/\(name)")
    try requireOwnedFile(file)
    original = try Data(contentsOf: file)
    guard
      let job = try PropertyListSerialization.propertyList(from: original, format: nil)
        as? [String: Any],
      job["Label"] as? String == String(name.dropLast(6)), job["Program"] == nil,
      job["RunAtLoad"] as? Bool == true, job["KeepAlive"] as? Bool == true,
      let env = job["EnvironmentVariables"] as? [String: String],
      let root = env["OMNYO_DATA_DIR"],
      let argv = job["ProgramArguments"] as? [String],
      let first = argv.first
    else { throw WorkerError("This launch agent does not match the Omnyo machine installer.") }

    plist = job
    data = URL(fileURLWithPath: root, isDirectory: true)
    guard env["OMNYO_APP_NPM_PREFIX"] == root + "/npm",
      try Self.enrolledHost(home: home, root: root) == host
    else { throw WorkerError("The launch agent and machine profile do not match.") }

    // Match the installer and the daemon's launch-agent repair format. The native
    // supervisor never evaluates the JavaScript wrapper or accepts a command.
    supervisor = root + "/npm/lib/node_modules/omnyo-app/dist/launchd-supervisor.mjs"
    if first == executable {
      guard argv.count == 11, [supervisor, root + "/bin/launchd-supervisor.mjs"].contains(argv[1]),
        argv[2] == "--",
        job["AssociatedBundleIdentifiers"] == nil
          || job["AssociatedBundleIdentifiers"] as? String == identifier
      else { throw WorkerError("Unrecognized Omnyo Worker launch configuration.") }
      mode = .attached
      arguments = Array(argv.dropFirst(3))
    } else {
      guard job["AssociatedBundleIdentifiers"] == nil, env["ELECTRON_RUN_AS_NODE"] == nil
      else { throw WorkerError("A different application already manages this service.") }
      mode = .standalone
      arguments = argv
    }

    guard arguments.count == 8,
      Array(arguments[1...4]) == [
        root + "/npm/bin/omnyo-app", "host-daemon", "--auto-update", "--host-daemon-port",
      ],
      let port = UInt16(arguments[5]), port >= 1024,
      arguments[6] == "--server-url", let url = URLComponents(string: arguments[7]),
      ["https", "http"].contains(url.scheme), url.host != nil, url.user == nil, url.password == nil,
      url.query == nil, url.fragment == nil
    else { throw WorkerError("Only a standard auto-updating Omnyo host daemon can use this app.") }
  }

  func verifyRuntime() throws {
    struct Config: Decodable { let serverUrl: String }
    let config = data.appendingPathComponent("config.json")
    try requireOwnedFile(config)
    let server = try JSONDecoder().decode(Config.self, from: Data(contentsOf: config)).serverUrl
    let slashes = CharacterSet(charactersIn: "/")
    guard server.trimmingCharacters(in: slashes) == arguments[7].trimmingCharacters(in: slashes),
      try readField(data.appendingPathComponent("host-daemon-port")) == arguments[5]
    else { throw WorkerError("The service port or server differs from this machine profile.") }
    try verifyNode(arguments[0])
    let package = data.appendingPathComponent("npm/lib/node_modules/omnyo-app")
    let entry = package.appendingPathComponent("dist/omnyo-app.js")
    let manifest = package.appendingPathComponent("dist/runtime-identity.json")
    try requireOwnedFile(entry)
    try requireOwnedFile(manifest)
    let runtime = try JSONDecoder().decode(Runtime.self, from: Data(contentsOf: manifest))
    let digest = SHA256.hash(data: try Data(contentsOf: entry)).map { String(format: "%02x", $0) }
      .joined()
    guard URL(fileURLWithPath: arguments[1]).resolvingSymlinksInPath() == entry,
      runtime.files.contains(where: { $0.path == "dist/omnyo-app.js" && $0.sha256 == digest })
    else { throw WorkerError("The installed Omnyo launcher does not match its runtime identity.") }
  }

  func configure(_ desired: Mode) throws {
    if desired == .attached { try verifyRuntime() }
    guard mode != desired else { return }
    var job = plist
    switch desired {
    case .attached:
      job["ProgramArguments"] = [executable, supervisor, "--"] + arguments
      job["AssociatedBundleIdentifiers"] = identifier
    case .standalone:
      job["ProgramArguments"] = arguments
      job.removeValue(forKey: "AssociatedBundleIdentifiers")
      var env = job["EnvironmentVariables"] as? [String: String]
      env?.removeValue(forKey: "ELECTRON_RUN_AS_NODE")
      job["EnvironmentVariables"] = env
    }
    let encoded = try PropertyListSerialization.data(
      fromPropertyList: job, format: .xml, options: 0)
    // The installer also checks this literal key/value pair on stop and uninstall.
    let xml = String(decoding: encoded, as: UTF8.self).replacingOccurrences(
      of: #"<key>OMNYO_DATA_DIR</key>\s*<string>"#, with: "<key>OMNYO_DATA_DIR</key><string>",
      options: .regularExpression)
    let updated = Data(xml.utf8)
    try requireOwnedFile(file)
    guard
      let parsed = try PropertyListSerialization.propertyList(from: updated, format: nil)
        as? NSDictionary,
      parsed.isEqual(to: job), try Data(contentsOf: file) == original
    else { throw WorkerError("The launch agent changed during setup. Check its status and retry.") }
    // A newly created plist must stay private even with a permissive shell umask.
    let mask = umask(0o077)
    defer { umask(mask) }
    try updated.write(to: file, options: .atomic)
  }

  static func enrolledHost(home: URL, root: String) throws -> String? {
    let profile = URL(fileURLWithPath: root, isDirectory: true)
    guard profile.deletingLastPathComponent().path == home.path + "/.omnyo-machines",
      profile.resolvingSymlinksInPath().path == root
    else { return nil }
    return try readField(profile.appendingPathComponent("host-id"))
  }

  func authorizeLaunch(args: [String], root: String) throws {
    guard mode == .attached, root == data.path,
      plist["ProgramArguments"] as? [String] == [executable] + args
    else { throw WorkerError("Launch arguments differ from the installed Omnyo Worker service.") }
  }

  func run() throws -> Int32 {
    try verifyRuntime()
    let child = Process()
    child.executableURL = URL(fileURLWithPath: arguments[0])
    child.arguments = Array(arguments.dropFirst())
    var env = ProcessInfo.processInfo.environment.filter {
      ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_CTYPE", "SSH_AUTH_SOCK"].contains($0.key)
    }
    env["PATH"] =
      URL(fileURLWithPath: arguments[0]).deletingLastPathComponent().path
      + ":/usr/bin:/bin:/usr/sbin:/sbin"
    env["OMNYO_DATA_DIR"] = data.path
    env["OMNYO_APP_NPM_PREFIX"] = data.path + "/npm"
    env["OMNYO_MACOS_APP_BUNDLE"] = bundlePath
    child.environment = env
    child.currentDirectoryURL = URL(fileURLWithPath: "/")
    try child.run()
    // Stay in the ancestry chain for macOS privacy attribution until the daemon exits.
    let sources = [SIGTERM, SIGINT, SIGHUP].map { number in
      signal(number, SIG_IGN)
      let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
      source.setEventHandler { if child.isRunning { kill(child.processIdentifier, number) } }
      source.resume()
      return source
    }
    child.waitUntilExit()
    for source in sources { source.cancel() }
    return child.terminationReason == .exit
      ? child.terminationStatus : 128 + child.terminationStatus
  }
}
