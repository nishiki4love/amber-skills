import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function toRealPath(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

/**
 * Return true when the module at `moduleUrl` is the script node was launched with.
 * Both sides go through realpath, so running via a symlinked skill directory
 * (e.g. ~/.claude/skills -> ~/.agents/skills) still counts as direct execution.
 */
export function isMainModule(moduleUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  return toRealPath(fileURLToPath(moduleUrl)) === toRealPath(argv1);
}
