import fs from 'node:fs';
import path from 'node:path';

export function pythonExecutable(root) {
  const executable = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  for (const directory of ['.venv', 'venv']) {
    const candidate = path.join(root, directory, ...executable);
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python';
}
