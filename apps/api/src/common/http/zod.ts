import { applyDecorators, ArgumentMetadata, Body, Injectable, PipeTransform, Query } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { Errors } from './app-exception';

@Injectable()
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}

  transform(value: unknown, _meta: ArgumentMetadata): z.output<T> {
    const result = this.schema.safeParse(value ?? {});
    if (!result.success) {
      throw Errors.badRequest(
        'Validation failed',
        'VALIDATION_FAILED',
        result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return result.data;
  }
}

/** JSON Schema for Swagger, generated from the same Zod schema that validates the request. */
export function toOpenApiSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'openapi-3.0' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

/** Validates and documents the request body. */
export const ZodBody = (schema: z.ZodType) => Body(new ZodValidationPipe(schema));
export const ApiZodBody = (schema: z.ZodType) => applyDecorators(ApiBody({ schema: toOpenApiSchema(schema) as never }));

/** Validates the query string. */
export const ZodQuery = (schema: z.ZodType) => Query(new ZodValidationPipe(schema));
export const ApiZodQuery = (schema: z.ZodObject) =>
  applyDecorators(
    ...Object.keys(schema.shape).map((name) => ApiQuery({ name, required: false })),
  );
