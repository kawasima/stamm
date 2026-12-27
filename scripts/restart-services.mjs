// Restart the launchd jobs that serve this checkout, so a build is what they run.
// A job is ours when its label starts with "dev.stamm." and its WorkingDirectory is
// the directory the build ran in; a build anywhere else (a worktree) restarts nothing.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

if (process.platform !== "darwin") process.exit(0);
const agents = join(homedir(), "Library", "LaunchAgents");
const uid = process.getuid();
for (const file of readdirSync(agents).filter((f) => f.startsWith("dev.stamm.") && f.endsWith(".plist"))) {
  const plist = join(agents, file);
  const read = (key) => execFileSync("plutil", ["-extract", key, "raw", plist], { encoding: "utf8" }).trim();
  if (read("WorkingDirectory") !== process.cwd()) continue;
  const label = read("Label");
  try {
    execFileSync("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`], { stdio: "ignore" });
    console.log(`restarted ${label}`);
  } catch {
    console.log(`${label} is not loaded; left as it is`);
  }
}
