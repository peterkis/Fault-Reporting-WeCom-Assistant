import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { outputPath, sourceRoot, safeFile } from './common.mjs';
import { verifyArtifact } from './verify-artifact.mjs';

// Only a source-review host installs this hook. Production and staged tests do not.
export function installSourceHost(root: string): void {
  sourceRoot(root); verifyArtifact(root);
  registerHooks({ resolve(specifier, context, nextResolve) {
    const absolute = path.isAbsolute(specifier);
    if ((absolute || specifier.startsWith('.') || specifier.startsWith('file:')) && context.parentURL) {
      const url = absolute ? pathToFileURL(specifier) : new URL(specifier, context.parentURL);
      if (url.protocol === 'file:') {
        const file = fileURLToPath(url);
        const relative = path.relative(root, file).split(path.sep).join('/');
        // Source validators inspect the checkout. Typed script and test helpers execute from the build.
        const typedHelper = /^(?:app\/server\/scripts|tests\/helpers)\/.+\.m[jt]s$/u.test(relative)
          && existsSync(file.slice(0, -4) + '.mts');
        if (typedHelper || relative.startsWith('app/server/src/') || relative.startsWith('shared/') || /^app\/pc-admin\/src\/.+\.mjs$/u.test(relative)) {
          const target = safeFile(path.join(root, '.build/runtime'), typedHelper ? outputPath(relative) : relative);
          return nextResolve(pathToFileURL(target).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  } });
}
