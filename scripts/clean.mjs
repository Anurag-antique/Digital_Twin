import fs from 'fs';
import path from 'path';

const targets = [
  path.resolve('frontend', 'dist'),
  path.resolve('backend', 'dist'),
  path.resolve('dist'),
];

for (const dir of targets) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`Removed ${dir}`);
  }
}
