import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { dbScope } from './db-scope';

/** Gives each request its own database scope (empty until a hospital route is authorized). */
@Injectable()
export class DbScopeMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    dbScope.enter(next);
  }
}
