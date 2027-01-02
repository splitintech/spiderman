import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
const entries = JSON.parse(
  readFileSync("artifacts/packages/manifest.json", "utf8"),
).packages;
for (const entry of entries) {
  const temp = mkdtempSync(join(tmpdir(), "spiderman-install-"));
  try {
    writeFileSync(
      join(temp, "package.json"),
      JSON.stringify({
        name: "spiderman-install-smoke",
        private: true,
        type: "module",
      }),
    );
    execFileSync(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        resolve("artifacts/packages", entry.file),
      ],
      { cwd: temp, stdio: "pipe", timeout: 120000 },
    );
    if (entry.name.endsWith("-cli")) {
      const cli = join(temp, "node_modules", ".bin", "spiderman");
      const result = JSON.parse(
        execFileSync(process.execPath, [cli, "help"], {
          cwd: temp,
          encoding: "utf8",
        }),
      );
      if (result.name !== "spiderman") throw Error("installed_cli_failed");
      const { SPIDERMAN_TEST_DATABASE_URL, ...env } = process.env;
      execFileSync(
        process.execPath,
        ["--test", resolve("tests/runtime-process.test.mjs")],
        {
          cwd: temp,
          stdio: "inherit",
          env: { ...env, SPIDERMAN_INSTALL_TEST_CLI: cli },
        },
      );
    } else
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `await import(${JSON.stringify(entry.name)});`,
        ],
        { cwd: temp, stdio: "pipe" },
      );
    if (
      [
        "@splitin/spiderman-mail-mime",
        "@splitin/spiderman-oauth-loopback",
      ].includes(entry.name)
    )
      execFileSync(
        process.execPath,
        ["-e", `require(${JSON.stringify(entry.name)});`],
        { cwd: temp, stdio: "pipe" },
      );
    console.log(entry.name + ": independent installation passed");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
console.log(
  `All ${entries.length} modules installed independently; no other Spiderman tarball was preinstalled.`,
);

const wheelDir = resolve("artifacts/python");
const wheels = readdirSync(wheelDir).filter((file) =>
  /^splitin_spiderman-.+\.whl$/.test(file),
);
if (wheels.length !== 1) throw Error("expected_one_spiderman_python_wheel");
const pythonTemp = mkdtempSync(join(tmpdir(), "spiderman-python-install-"));
try {
  const envdir = join(pythonTemp, ".venv");
  execFileSync("python3", ["-m", "venv", envdir], {
    cwd: pythonTemp,
    stdio: "pipe",
  });
  const python =
    process.platform === "win32"
      ? join(envdir, "Scripts", "python.exe")
      : join(envdir, "bin", "python");
  execFileSync(
    python,
    [
      "-I",
      "-m",
      "pip",
      "install",
      "--no-index",
      "--no-deps",
      join(wheelDir, wheels[0]),
    ],
    { cwd: pythonTemp, stdio: "pipe" },
  );
  execFileSync(
    python,
    [
      "-I",
      "-c",
      [
        "from importlib.metadata import distribution",
        "from spiderman import SpidermanClient, SpidermanError",
        "package = distribution('splitin-spiderman')",
        "assert any(str(path).endswith('/LICENSE') for path in package.files)",
        "assert any(str(path).endswith('/THIRD_PARTY_NOTICES.md') for path in package.files)",
        "assert callable(SpidermanClient) and issubclass(SpidermanError, Exception)",
      ].join("\n"),
    ],
    { cwd: pythonTemp, stdio: "pipe" },
  );
  console.log(wheels[0] + ": isolated Python SDK installation passed");
} finally {
  rmSync(pythonTemp, { recursive: true, force: true });
}
