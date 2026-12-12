// The manager runs ZIP validation and Mojang's DataFixer out of process. Only
// the staged archive and staging directory belong to this conversion.
import fs from 'node:fs/promises';
import path from 'node:path';
import { WorldImportError } from './world-import.mjs';
import { materializeBrowserWorld } from './world-import-materialize.mjs';

const [archive, worldDir, player, java, releaseFile] = process.argv.slice(2);
try {
  const release = JSON.parse(await fs.readFile(releaseFile, 'utf8'));
  const { settings } = await materializeBrowserWorld(await fs.readFile(archive), worldDir, {
    player, java, serverDir: path.dirname(releaseFile), release,
  });
  process.stdout.write(JSON.stringify({ settings }));
} catch (error) {
  if (error instanceof WorldImportError) process.stdout.write(JSON.stringify({ refused: error.code }));
  else { console.error(error); process.exitCode = 1; }
}
