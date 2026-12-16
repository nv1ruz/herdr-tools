// A flat list of changed files as a folder tree. Pure: no app, runs under `node`.
//
// Each node is { dir: true, name, path, children } or
// { dir: false, name, path, index, file }, where `index` is the file's position in the list it
// came from. Folders come before files, each group sorted by name.

export function buildFileTree(files) {
  const root = { dir: true, name: "", path: "", children: [], dirs: new Map() };
  (files ?? []).forEach((file, index) => {
    const parts = String(file.path).split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i];
      let child = node.dirs.get(name);
      if (!child) {
        child = { dir: true, name, path: parts.slice(0, i + 1).join("/"), children: [], dirs: new Map() };
        node.dirs.set(name, child);
        node.children.push(child);
      }
      node = child;
    }
    node.children.push({ dir: false, name: parts[parts.length - 1], path: file.path, index, file });
  });
  const sort = (node) => {
    node.children.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    for (const child of node.children) if (child.dir) sort(child);
  };
  sort(root);
  return root.children;
}
