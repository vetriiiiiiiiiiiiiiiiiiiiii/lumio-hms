import { HttpException, HttpStatus } from '@nestjs/common';

/** Application error with a stable machine-readable code (see docs/API_SPECIFICATION.md §Errors). */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super({ code, message, details }, status);
  }
}

export const Errors = {
  unauthorized: (message = 'Authentication required', code = 'AUTH_REQUIRED') =>
    new AppException(HttpStatus.UNAUTHORIZED, code, message),
  forbidden: (message = 'You do not have permission to perform this action', code = 'FORBIDDEN') =>
    new AppException(HttpStatus.FORBIDDEN, code, message),
  notFound: (entity: string) => new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${entity} not found`),
  conflict: (message: string, code = 'CONFLICT') => new AppException(HttpStatus.CONFLICT, code, message),
  badRequest: (message: string, code = 'BAD_REQUEST', details?: unknown) =>
    new AppException(HttpStatus.BAD_REQUEST, code, message, details),
};
