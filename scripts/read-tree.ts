import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Reads `paths` under `root` (files or folders, folders whole) into a map of POSIX paths relative to
 * `root` to their bytes, sorted by path: the tree `validateCatalog` takes. A path that doesn't exist
 * is left out, so the catalog's checks report what is missing. A link, or anything but a plain file
 * or folder, is refused: the catalog holds only those.
 */
export async function readTree(
  root: string,
  paths: readonly string[],
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const visit = async (path: string): Promise<void> => {
    const stats = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (stats === undefined) return;
    if (stats.isFile()) {
      files.set(path, new Uint8Array(await readFile(join(root, path))));
    } else if (stats.isDirectory()) {
      for (const name of await readdir(join(root, path))) await visit(`${path}/${name}`);
    } else {
      throw new Error(
        `${path} is ${stats.isSymbolicLink() ? "a link" : "neither a file nor a folder"}: the catalog holds only plain files and folders; replace it with what it points to`,
      );
    }
  };
  for (const path of paths) await visit(path);
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
