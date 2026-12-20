import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@lumio/db';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { loadConfig } from '../../src/common/config/env';
import { EmailProvider, type EmailMessage, type EmailSendResult } from '../../src/notifications/email.provider';

/** Captures outgoing email so tests can follow real links (reset, verification, invitation). */
export class CapturingEmailProvider extends EmailProvider {
  readonly configured = true;
  readonly sent: EmailMessage[] = [];
  /** Make the next N sends fail, to exercise retries. */
  failures = 0;
  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (this.failures > 0) {
      this.failures--;
      return { status: 'FAILED', error: 'HTTP 503' };
    }
    this.sent.push(message);
    return { status: 'SENT', providerMessageId: `test-${this.sent.length}` };
  }
  lastTokenFor(to: string, template: string): string {
    const msg = [...this.sent].reverse().find((m) => m.to === to && m.template === template);
    const token = msg ? /token=([A-Za-z0-9_-]+)/.exec(msg.text)?.[1] : undefined;
    if (!token) throw new Error(`No ${template} email captured for ${to}`);
    return token;
  }
}

export interface TestContext {
  app: INestApplication;
  http: () => ReturnType<typeof request>;
  prisma: PrismaClient;
  email: CapturingEmailProvider;
  close: () => Promise<void>;
}

export async function createTestApp(): Promise<TestContext> {
  const email = new CapturingEmailProvider();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(EmailProvider)
    .useValue(email)
    .compile();
  const app = moduleRef.createNestApplication({ logger: ['error'], rawBody: true });
  configureApp(app, loadConfig());
  await app.init();
  const prisma = new PrismaClient();
  return {
    app,
    http: () => request(app.getHttpServer()),
    prisma,
    email,
    close: async () => {
      await prisma.$disconnect();
      await app.close();
    },
  };
}

export const API = '/api/v1';
