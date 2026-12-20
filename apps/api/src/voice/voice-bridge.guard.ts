import { createHash, timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { AppException, Errors } from '../common/http/app-exception';

/**
 * The voice bridge (telephony + speech + language model, run by Lumio) authenticates with a shared
 * secret, VOICE_BRIDGE_TOKEN. Without it every bridge route answers 503: the AI receptionist is not
 * connected. Routes using this guard are @Public() for the user guards and protected here instead.
 */
@Injectable()
export class VoiceBridgeGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.VOICE_BRIDGE_TOKEN;
    if (!expected) throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, 'VOICE_BRIDGE_NOT_CONFIGURED', 'The AI receptionist is not connected (VOICE_BRIDGE_TOKEN is not set)');
    const header = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>().headers.authorization ?? '';
    const given = header.startsWith('Bearer ') ? header.slice(7) : '';
    const a = createHash('sha256').update(given).digest();
    const b = createHash('sha256').update(expected).digest();
    if (!given || !timingSafeEqual(a, b)) throw Errors.unauthorized('Invalid voice bridge credentials', 'VOICE_BRIDGE_UNAUTHORIZED');
    return true;
  }
}
