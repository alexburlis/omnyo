import Darwin
import Foundation

let usage = """
  Omnyo Worker for macOS
  Usage: Omnyo --version | list | status HOST_ID | attach HOST_ID | detach HOST_ID
  Attach or detach an enrolled machine for the next login. Active work continues.
  """

func main() throws -> Int32 {
  let args = Array(CommandLine.arguments.dropFirst())
  if args == ["--version"] {
    guard
      let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString")
        as? String
    else { throw WorkerError("Run Worker from its application bundle.") }
    print("Omnyo Worker \(version)")
    return 0
  }
  if args.isEmpty || args == ["--help"] {
    print(usage)
    return 0
  }
  guard getuid() != 0, geteuid() == getuid(), let user = getpwuid(getuid())
  else { throw WorkerError("Run as the signed-in user without sudo.") }
  let home = URL(fileURLWithPath: String(cString: user.pointee.pw_dir), isDirectory: true)
  if args == ["list"] {
    let agents = try Service.hosts(home: home).sorted()
    for agent in agents {
      if let range = agent.range(of: #"-host_[A-Za-z0-9_-]+\.plist$"#, options: .regularExpression)
      {
        print(agent[range].dropFirst().dropLast(6))
      }
    }
    if agents.isEmpty { print("No enrolled Omnyo machine found.") }
    return 0
  }
  guard Bundle.main.executableURL?.resolvingSymlinksInPath().path == executable,
    Bundle.main.bundleIdentifier == identifier
  else { throw WorkerError("Place OmnyoWorker.app in /Applications before using it.") }
  if args.count == 2, ["attach", "detach", "status"].contains(args[0]) {
    let service = try Service(home: home, host: args[1])
    if args[0] == "status" {
      print(
        "Configured for next login: \(service.mode == .attached ? "Omnyo Worker" : "standalone Node.js")"
      )
      try service.verifyRuntime()
      print("Worker runtime verified. Check live permissions in Omnyo on your controlling device.")
    } else {
      let mode: Service.Mode = args[0] == "attach" ? .attached : .standalone
      try service.configure(mode)
      print(
        "Configured \(args[1]) for \(mode == .attached ? "Omnyo Worker" : "standalone Node.js"). Sign out and back in when work is idle."
      )
    }
    return 0
  }
  let env = ProcessInfo.processInfo.environment
  guard getppid() == 1, args.count == 10, args[1] == "--",
    let root = env["OMNYO_DATA_DIR"],
    let host = try Service.enrolledHost(home: home, root: root)
  else { throw WorkerError(usage) }
  let service = try Service(home: home, host: host)
  try service.authorizeLaunch(args: args, root: root)
  return try service.run()
}

do {
  exit(try main())
} catch {
  let message = (error as? WorkerError)?.description ?? error.localizedDescription
  FileHandle.standardError.write(Data("Omnyo Worker: \(message)\n".utf8))
  exit(1)
}
