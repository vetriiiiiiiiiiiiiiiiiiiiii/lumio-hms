import { createHash } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in S3 server for tests (path-style URLs). It keeps objects in memory and enforces what
 * our driver relies on: signed requests, If-None-Match on create, and the SHA-256 checksum.
 */
export class FakeS3 {
  readonly objects = new Map<string, { body: Buffer; headers: IncomingHttpHeaders }>();
  readonly requests: Array<{ method: string; url: string; headers: IncomingHttpHeaders }> = [];
  failNext = 0;
  pageSize = 2;
  private server!: Server;

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        this.requests.push({ method: req.method!, url: req.url!, headers: req.headers });
        const xml = (status: number, code: string) => {
          res.writeHead(status, { 'Content-Type': 'application/xml' });
          res.end(req.method === 'HEAD' ? undefined : `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
        };
        if (this.failNext > 0) {
          this.failNext--;
          return xml(500, 'InternalError');
        }
        if (!String(req.headers.authorization ?? '').startsWith('AWS4-HMAC-SHA256 ')) return xml(403, 'AccessDenied');
        const url = new URL(req.url!, 'http://x');
        const key = decodeURIComponent(url.pathname.slice(1));
        if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
          // ListObjectsV2, two keys per page so tests cover paging.
          const bucket = key.replace(/\/$/, '');
          const all = [...this.objects.keys()].filter((k) => k.startsWith(`${bucket}/`)).map((k) => k.slice(bucket.length + 1)).sort();
          const start = Number(url.searchParams.get('continuation-token') ?? 0);
          const page = all.slice(start, start + this.pageSize);
          const more = start + this.pageSize < all.length;
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          return res.end(`<?xml version="1.0"?><ListBucketResult><Name>${key}</Name><KeyCount>${page.length}</KeyCount><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + this.pageSize}</NextContinuationToken>` : ''}${page.map((k) => `<Contents><Key>${k}</Key><Size>1</Size></Contents>`).join('')}</ListBucketResult>`);
        }
        const body = Buffer.concat(chunks);
        if (req.method === 'PUT') {
          if (req.headers['if-none-match'] === '*' && this.objects.has(key)) return xml(412, 'PreconditionFailed');
          const want = req.headers['x-amz-checksum-sha256'];
          if (want && want !== createHash('sha256').update(body).digest('base64')) return xml(400, 'BadDigest');
          this.objects.set(key, { body, headers: req.headers });
          res.writeHead(200, { ETag: '"x"' });
          return res.end();
        }
        const obj = this.objects.get(key);
        if (req.method === 'GET' || req.method === 'HEAD') {
          if (!obj) return xml(404, 'NoSuchKey');
          res.writeHead(200, { 'Content-Length': obj.body.length, 'Content-Type': 'application/octet-stream' });
          return res.end(req.method === 'HEAD' ? undefined : obj.body);
        }
        if (req.method === 'DELETE') {
          this.objects.delete(key);
          res.writeHead(204);
          return res.end();
        }
        xml(405, 'MethodNotAllowed');
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise((r) => this.server.close(r));
  }
}
