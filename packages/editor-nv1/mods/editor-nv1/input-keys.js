// Installs the `mod:<name> > Input` key bindings from keys.json with the deeper key
// context the native text inputs use. Since a section by that name is not a real mod
// context on its own, the bindings are registered with cx.bind_keys and refreshed
// whenever keys() changes.

import { keys } from "herdr";

let installedSignature = null;

function allKeysSignature() {
  return JSON.stringify(keys() ?? []);
}

export function installInputKeys(name, cx) {
  const signature = allKeysSignature();
  if (signature === installedSignature) return;
  const section = `mod:${name} > Input`;
  const bindings = (keys() ?? [])
    .filter((k) => k.section === section && typeof k.keys === "string" && k.keys && typeof k.action === "string" && k.action)
    .map((k) => ({ keystroke: k.keys, action: k.action, context: `mod == ${name} > Input` }));
  try {
    if (bindings.length) cx.bind_keys(bindings);
  } catch (error) {
    console.log(`${name}: could not install ${section} keys: ${error}`);
  }
  installedSignature = signature;
}

export function watchInputKeys(name, cx) {
  if (allKeysSignature() === installedSignature) return;
  cx.spawn(async (cx) => {
    await cx.sleep(0);
    installInputKeys(name, cx);
  });
}
