// The manager runs ZIP validation and Mojang's DataFixer out of process. Only
// the staged archive and staging directory belong to this conversion. Its answer, on stdout: { settings, leftOut: the players
// whose file could not be converted, for the log }, { refused:
// the code, reason: what it means for the player (refusalReason), detail: what it names }, or { failed: 'importTimeout' }
// when the machine was too slow; anything else fails (exit 1, the error on stderr).
import fs from 'node:fs/promises';
import path from 'node:path';
import { refusalReason, WorldImportError } from './world-import.mjs';
import { materializeBrowserWorld, WorldImportTimeout } from './world-import-materialize.mjs';

const [archive, worldDir, player, java, releaseFile] = process.argv.slice(2);
try {
  const release = JSON.parse(await fs.readFile(releaseFile, 'utf8'));
  const { settings, leftOut } = await materializeBrowserWorld(await fs.readFile(archive), worldDir, {
    player, java, serverDir: path.dirname(releaseFile), release,
  });
  process.stdout.write(JSON.stringify({ settings, leftOut }));
} catch (error) {
  if (error instanceof WorldImportError) process.stdout.write(JSON.stringify({ refused: error.code, reason: refusalReason(error.code), detail: error.detail.slice(0, 120) }));
  else if (error instanceof WorldImportTimeout) process.stdout.write(JSON.stringify({ failed: 'importTimeout' }));
  else { console.error(error); process.exitCode = 1; }
}
