import { spawn } from "node:child_process";

const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

const procs = [
  { name: "backend", color: "\x1b[36m", args: ["run", "dev:backend"] },
  { name: "frontend", color: "\x1b[35m", args: ["run", "dev:frontend"] },
];

const children = [];
let shuttingDown = false;

function prefixStream(stream, label, color, target) {
  let buf = "";
  stream.on("data", (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      target.write(`${color}[${label}]\x1b[0m ${line}\n`);
    }
  });
  stream.on("end", () => {
    if (buf.length > 0) {
      target.write(`${color}[${label}]\x1b[0m ${buf}\n`);
    }
  });
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed && child.pid) {
      if (isWin) {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          stdio: "ignore",
        });
      } else {
        child.kill("SIGTERM");
      }
    }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

for (const p of procs) {
  const child = spawn(npmCmd, p.args, {
    stdio: ["inherit", "pipe", "pipe"],
    shell: isWin,
  });
  children.push(child);

  prefixStream(child.stdout, p.name, p.color, process.stdout);
  prefixStream(child.stderr, p.name, p.color, process.stderr);

  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`[${p.name}] exited with code ${code ?? 0}`);
      shutdown(code ?? 1);
    }
  });
}
