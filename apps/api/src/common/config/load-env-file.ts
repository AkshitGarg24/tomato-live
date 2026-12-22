import { existsSync } from 'node:fs';
import { join } from 'node:path';

// The same number of levels from src/common/config and from dist/common/config.
const ENV_FILE = join(__dirname, '../../../../../.env');

/** Loads .env from the repository root if it exists. Variables that are already set win. */
export function loadEnvFile(): void {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}
