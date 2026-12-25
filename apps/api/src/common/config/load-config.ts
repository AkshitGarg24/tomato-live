import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { StartupError } from '../errors/startup-error';
import { AppConfig } from './app-config';

/** The public value in .env.example. Anyone can read it, so production must not use it. */
export const JWT_SECRET_PLACEHOLDER = 'local-development-only-do-not-use-in-production';

export class ConfigError extends StartupError {
  constructor(problems: string[]) {
    super(['Invalid configuration:', ...problems.map((problem) => `- ${problem}`)].join('\n'));
    this.name = 'ConfigError';
  }
}

/** Builds the configuration, or throws a ConfigError that names every bad variable but no values. */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const names = Object.keys(new AppConfig());
  // An empty value, such as "METRICS_TOKEN=", counts as not set.
  const provided = Object.fromEntries(
    names.filter((name) => env[name]?.trim()).map((name) => [name, env[name]]),
  );
  const config = plainToInstance(AppConfig, provided);

  const problems = validateSync(config).map(({ property, constraints }) =>
    property in provided
      ? (Object.values(constraints ?? {})[0] ?? `${property} is invalid`)
      : `${property} is required but not set`,
  );
  if (config.NODE_ENV === 'production' && config.JWT_SECRET === JWT_SECRET_PLACEHOLDER) {
    problems.push('JWT_SECRET must not be the public placeholder from .env.example in production');
  }
  if ('ADMIN_EMAIL' in provided !== 'ADMIN_PASSWORD' in provided) {
    problems.push('ADMIN_EMAIL and ADMIN_PASSWORD must be set together, or not at all');
  }
  if (problems.length > 0) throw new ConfigError(problems);

  return config;
}
