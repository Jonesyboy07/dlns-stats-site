import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

it('serves the shared English catalogs in development', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const vite = await createServer({
    configFile: path.join(root, 'vite.config.js'),
    server: { middlewareMode: true, hmr: false, watch: { ignored: ['**/*'] } },
  });
  const http = createHttpServer(vite.middlewares);
  try {
    await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
    const catalog = path.resolve(root, '../localisation/en/navigation.json').replaceAll('\\', '/');
    const response = await fetch(`http://127.0.0.1:${http.address().port}/@fs/${catalog}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Community');
  } finally {
    await new Promise((resolve, reject) => http.close((error) => error ? reject(error) : resolve()));
    await vite.close();
  }
});
