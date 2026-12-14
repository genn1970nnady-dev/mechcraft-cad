import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
const source = 'apps/web/dist', destination = 'apps/android/app/src/main/assets/www';
if (!existsSync(`${source}/index.html`)) throw new Error('Сначала выполните npm run build');
rmSync(destination, { recursive: true, force: true });
mkdirSync(destination, { recursive: true });
cpSync(source, destination, { recursive: true });
console.log(`Локальные ресурсы скопированы: ${destination}`);
