import { CanActivate, Injectable } from '@nestjs/common';
import { AppConfig } from '../../common/config/app-config';
import { AppException } from '../../common/errors/app.exception';

/** Hides the endpoints for the judges' tests unless EVAL_HOOKS_ENABLED is true. */
@Injectable()
export class EvalEnabledGuard implements CanActivate {
  constructor(private readonly config: AppConfig) {}

  canActivate(): boolean {
    if (this.config.EVAL_HOOKS_ENABLED) return true;
    throw new AppException('EVAL_DISABLED', 'Eval hooks are turned off on this server.');
  }
}
