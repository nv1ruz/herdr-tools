// Writing a file on another machine through sh, checking first that its contents
// are still the expected base text. The new text goes to a nearby temp file in
// chunks, then replaces the target's contents (keeping its permissions/links).

import { exec } from "herdr";

const CHUNK = 60000;

async function readRemote(path, on) {
  const r = await exec("sh", ["-c", 'if [ -e "$1" ] || [ -L "$1" ]; then cat "$1"; else exit 3; fi', "ed-read", path],
    { on, timeout: 10000 });
  if (r.code === 3) return { absent: true };
  if (r.code !== 0) throw new Error("Could not read the remote file");
  return { text: r.stdout };
}

export async function writeRemote(path, on, text, expected) {
  const current = await readRemote(path, on);
  if (expected === null) {
    if (!current.absent) throw new Error("The file changed on disk");
  } else if (current.absent || current.text !== expected) {
    throw new Error("The file changed on disk");
  }

  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
  const temp = `${dir}.editor-nv1-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let wrote = false;
  try {
    let pos = 0;
    if (!text.length) {
      const r = await exec("sh", ["-c", 'printf %s "" > "$1"', "ed-write", temp], { on, timeout: 30000 });
      if (r.code !== 0) throw new Error("Could not write the file");
      wrote = true;
    }
    while (pos < text.length) {
      let end = Math.min(text.length, pos + CHUNK);
      if (end < text.length) {
        const code = text.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end--;
        if (end === pos) end = Math.min(text.length, pos + CHUNK);
      }
      const piece = text.slice(pos, end);
      const script = wrote ? 'printf %s "$2" >> "$1"' : 'printf %s "$2" > "$1"';
      const r = await exec("sh", ["-c", script, "ed-write", temp, piece], { on, timeout: 30000 });
      if (r.code !== 0) throw new Error("Could not write the file");
      wrote = true;
      pos = end;
    }
    const replaced = await exec("sh", ["-c", 'cat "$1" > "$2" && rm -f "$1"', "ed-done", temp, path],
      { on, timeout: 30000 });
    if (replaced.code !== 0) throw new Error("Could not write the file");
  } catch (error) {
    if (wrote) await exec("sh", ["-c", 'rm -f "$1"', "ed-clean", temp], { on }).catch(() => {});
    throw error;
  }
}
