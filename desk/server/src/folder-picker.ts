/**
 * Opens the operating system's own folder dialog, so a project folder can be
 * picked instead of typed. The desk server runs on the same computer as the
 * browser (127.0.0.1 only), so the dialog appears on the person's screen.
 *
 * DESK_FOLDER_PICKER names another program to run instead (the tests use a
 * fake): it prints the chosen folder, or exits non-zero when cancelled.
 */
import { spawn } from "node:child_process";
import { ActionError } from "./actions.ts";

const PROMPT = "Choose the project folder";

interface Picker {
  bin: string;
  args: string[];
  /** A non-zero exit that means the person closed the dialog. */
  cancelled: (code: number, stderr: string) => boolean;
}

function pickers(): Picker[] {
  const custom = process.env.DESK_FOLDER_PICKER;
  if (custom) return [{ bin: custom, args: [], cancelled: () => true }];
  if (process.platform === "darwin")
    return [
      {
        bin: "osascript",
        // `activate` brings the dialog in front of the browser.
        args: ["-e", "activate", "-e", `POSIX path of (choose folder with prompt "${PROMPT}")`],
        cancelled: (_code, stderr) => /-128/.test(stderr),
      },
    ];
  if (process.platform === "win32")
    return [
      {
        bin: "powershell.exe",
        args: [
          "-NoProfile",
          "-STA",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms;" +
            "$owner = New-Object System.Windows.Forms.Form -Property @{TopMost=$true};" +
            `$d = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{Description='${PROMPT}'};` +
            "if ($d.ShowDialog($owner) -eq 'OK') { $d.SelectedPath }",
        ],
        cancelled: () => false,
      },
    ];
  return [
    { bin: "zenity", args: ["--file-selection", "--directory", `--title=${PROMPT}`], cancelled: (code) => code === 1 },
    { bin: "kdialog", args: ["--getexistingdirectory", ".", "--title", PROMPT], cancelled: (code) => code === 1 },
  ];
}

type Outcome = { path?: string } | { missing: true };

function run(p: Picker): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(p.bin, p.args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    // Nobody keeps a dialog open for ten minutes on purpose.
    const timer = setTimeout(() => child.kill(), 10 * 60_000);
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (e.code === "ENOENT") resolve({ missing: true });
      else reject(new ActionError(`The folder dialog did not open: ${e.message}`));
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      // macOS ends folders with "/"; keep "/" itself and "C:\".
      const path = stdout.trim().replace(/([^:/\\])[/\\]+$/, "$1");
      if (code === 0) return resolve(path ? { path } : {});
      if (code === null || p.cancelled(code, stderr)) return resolve({});
      reject(new ActionError(`The folder dialog failed: ${(stderr || stdout).trim().slice(0, 300)}`));
    });
  });
}

let open: Promise<{ path?: string }> | undefined;

/** The chosen folder's absolute path, or no path when the dialog was cancelled. */
export function pickFolder(): Promise<{ path?: string }> {
  // A second click while the dialog is up waits for the same dialog.
  open ??= (async () => {
    for (const p of pickers()) {
      const r = await run(p);
      if (!("missing" in r)) return r;
    }
    throw new ActionError("This computer has no folder dialog the desk can open. Type the folder's path instead.");
  })().finally(() => (open = undefined));
  return open;
}
