/**
 * Serve the app on the home Wi-Fi so a phone can open it (A-09).
 *   npm run dev:lan       dev server, live reload
 *   npm run preview:lan   production build, faster on the phone
 * Cross-platform (Windows, macOS, Linux): plain Node, no shell tools.
 */
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";

const mode = process.argv[2] === "preview" ? "preview" : "dev";
const port = Number(process.env.PORT ?? 3000);

/** Private IPv4 addresses of this PC (192.168.x.x, 10.x.x.x, 172.16–31.x.x). */
function lanAddresses(): string[] {
  const isPrivate = (ip: string) =>
    /^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  return Object.values(networkInterfaces())
    .flat()
    .filter(
      (i): i is NonNullable<typeof i> => !!i && i.family === "IPv4" && !i.internal && isPrivate(i.address),
    )
    .map((i) => i.address);
}

// CP_LAN_HOSTS overrides detection (e.g. a VPN or an unusual router range).
const ips = process.env.CP_LAN_HOSTS?.split(",").filter(Boolean) ?? lanAddresses();
if (ips.length === 0) {
  console.error("No Wi-Fi/LAN address found. Connect this PC to the home network and try again.");
  process.exit(1);
}

console.log("\nOpen on the phone (same Wi-Fi):");
for (const ip of ips) console.log(`  http://${ip}:${port}`);
console.log(
  "Windows: if the phone cannot connect, allow Node.js on Private networks when the firewall asks.\n",
);

const env = { ...process.env, CP_LAN_HOSTS: ips.join(",") };
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const run = (args: string[]) =>
  new Promise<number>((resolve) => {
    const child = spawn(npx, args, { stdio: "inherit", env, shell: process.platform === "win32" });
    child.on("exit", (code) => resolve(code ?? 0));
  });

if (mode === "dev") {
  process.exit(await run(["next", "dev", "--hostname", "0.0.0.0", "--port", String(port)]));
} else {
  const built = await run(["next", "build"]);
  if (built !== 0) process.exit(built);
  process.exit(await run(["next", "start", "--hostname", "0.0.0.0", "--port", String(port)]));
}
