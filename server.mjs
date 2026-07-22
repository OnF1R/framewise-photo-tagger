import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHandler } from './src/app.mjs';
import { AuthService } from './src/auth.mjs';
import { loadConfig } from './src/config.mjs';
import { createDatabase } from './src/db.mjs';
import { Repository } from './src/repository.mjs';
import { ComfyUiClient } from './src/services/comfyui-client.mjs';
import { recoverInterruptedDeletions } from './src/services/deletion-recovery.mjs';
import { JobManager } from './src/services/job-manager.mjs';
import { createGoogleTokenProvider } from './src/storage/google-auth.mjs';
import { GoogleDriveStorage } from './src/storage/google-drive-storage.mjs';
import { LocalStorage } from './src/storage/local-storage.mjs';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig(process.env, rootDir);
const db = createDatabase(config.databasePath);
const repository = new Repository(db);
repository.recoverInterruptedJobs();

let storage;
let deletionRecoveryPromise = null;

function runDeletionRecovery() {
  if (!deletionRecoveryPromise) {
    deletionRecoveryPromise = recoverInterruptedDeletions({ repository, storage })
      .finally(() => { deletionRecoveryPromise = null; });
  }
  return deletionRecoveryPromise;
}

if (config.storageDriver === 'google') {
  const tokenProvider = await createGoogleTokenProvider(config.google);
  storage = new GoogleDriveStorage(config.google, tokenProvider);
  storage.init()
    .catch((error) => console.warn(`Google Drive пока недоступен: ${error.message}`))
    .then(() => runDeletionRecovery())
    .catch((error) => console.warn(`Не удалось завершить прерванное удаление: ${error.message}`));
} else {
  storage = new LocalStorage(config.local);
  await storage.init();
  await runDeletionRecovery();
}

const deletionRecoveryTimer = setInterval(() => {
  runDeletionRecovery().catch((error) => console.warn(`Не удалось проверить прерванные удаления: ${error.message}`));
}, 60_000);
deletionRecoveryTimer.unref();

const comfy = new ComfyUiClient(config.comfy);
const jobManager = new JobManager({ repository, storage, comfy });
const auth = new AuthService(config.auth);
const handler = createHandler({
  config,
  repository,
  storage,
  comfy,
  jobManager,
  auth,
  publicDir: path.join(rootDir, 'public')
});
const server = createServer(handler);

server.listen(config.port, config.host, () => {
  console.log(`Photo Tagger: http://${config.host}:${config.port} (${config.storageDriver})`);
});

function shutdown(signal) {
  console.log(`${signal}: завершаю работу`);
  clearInterval(deletionRecoveryTimer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
