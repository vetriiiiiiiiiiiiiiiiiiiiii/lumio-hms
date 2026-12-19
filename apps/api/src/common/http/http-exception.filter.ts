import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Prisma } from '@lumio/db';
import type { Response } from 'express';
import type { ApiErrorBody } from '@lumio/types';
import type { AppRequest } from './request-context';
import { PrismaService } from '../prisma/prisma.service';

/** Converts every error into the standard envelope. Never leaks stack traces, SQL or PHI. */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  constructor(private readonly prisma: PrismaService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<AppRequest>();
    const body = this.toBody(exception, req.requestId);
    if (body.error.statusCode >= 500) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error({ requestId: req.requestId, name: err.name, message: err.message, stack: err.stack });
      this.prisma.systemError
        .create({ data: { source: 'api', code: body.error.code, message: err.message.slice(0, 1000), requestId: req.requestId } })
        .catch(() => undefined);
    }
    res.status(body.error.statusCode).json(body);
  }

  private toBody(exception: unknown, requestId: string): ApiErrorBody {
    const make = (statusCode: number, code: string, message: string, details?: unknown): ApiErrorBody => ({
      error: { code, message, statusCode, requestId, ...(details !== undefined ? { details } : {}) },
    });

    if (exception instanceof ThrottlerException) {
      return make(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many requests. Please try again later.');
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const r = exception.getResponse();
      if (typeof r === 'object' && r !== null && 'code' in r) {
        const o = r as { code: string; message: string; details?: unknown };
        return make(status, o.code, o.message, o.details);
      }
      const message = typeof r === 'string' ? r : ((r as { message?: string }).message ?? exception.message);
      return make(status, defaultCode(status), Array.isArray(message) ? message.join('; ') : String(message));
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') return make(HttpStatus.CONFLICT, 'CONFLICT', 'A record with these details already exists');
      if (exception.code === 'P2025') return make(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Record not found');
    }
    return make(HttpStatus.INTERNAL_SERVER_ERROR, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }
}

function defaultCode(status: number): string {
  switch (status) {
    case 400: return 'BAD_REQUEST';
    case 401: return 'AUTH_REQUIRED';
    case 403: return 'FORBIDDEN';
    case 404: return 'NOT_FOUND';
    case 409: return 'CONFLICT';
    case 423: return 'LOCKED';
    default: return status >= 500 ? 'INTERNAL_ERROR' : 'ERROR';
  }
}
