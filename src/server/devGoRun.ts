import * as cp from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';

export const canUseDevGoRun = async (root: string): Promise<boolean> => {
  try {
    await Promise.all([fs.access(path.join(root, 'main.go')), fs.access(path.join(root, 'go.mod'))]);
  } catch {
    return false;
  }

  return await hasGoBinary();
};

const hasGoBinary = async (): Promise<boolean> => {
  return await new Promise<boolean>((resolve) => {
    cp.execFile('go', ['version'], { timeout: 2000 }, (error) => {
      resolve(!error);
    });
  });
};
