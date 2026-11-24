import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const frontend = resolve(process.env.CHALKLINE_FRONTEND ?? '/opt/gradroom');
const requireFrontend = createRequire(frontend + '/package.json');
await mkdir('public', { recursive: true });
await copyFile(
  requireFrontend.resolve('pdfjs-dist/build/pdf.worker.min.mjs'),
  'public/pdf.worker.min.mjs',
);
await build({
  entryPoints: ['client.ts'],
  outfile: 'public/client.js',
  bundle: true,
  minify: true,
  format: 'esm',
  plugins: [{
    name: 'chalkline-assets',
    setup(builder) {
      builder.onResolve({ filter: /pdf\.worker\.min\.mjs\?url$/ }, () => ({
        path: './pdf.worker.min.mjs', namespace: 'worker-url',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'worker-url' }, () => ({
        contents: 'export default new URL("./pdf.worker.min.mjs", import.meta.url).href;',
      }));
      builder.onResolve({ filter: /^@\// }, (args) =>
        builder.resolve(resolve(frontend, 'src', args.path.slice(2)), {
          resolveDir: frontend, kind: args.kind,
        }),
      );
    },
  }],
});
