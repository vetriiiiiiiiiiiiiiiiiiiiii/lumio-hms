import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

/** A new id for one API server instance (job leases, health). Unique even for two apps in one process. */
export const newInstanceId = () => `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;
