// 只读经营服务的 HTTP 入口（node:http，零外部依赖）。
// 资源分为场务视角（窗口、计量）、运营人视角（租户视图、账单）与对账、报量证据链。
import { createServer } from 'node:http';
import { RinkService, ValidationError, createServiceFromFile } from './service.mjs';
import { pathToFileURL } from 'node:url';

const json = (res, status, body) => {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
};

const readBody = (req) => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
    if (raw.length > 1_048_576) reject(new ValidationError('请求体超过 1MiB 上限'));
  });
  req.on('end', () => {
    if (!raw) return resolve({});
    try {
      resolve(JSON.parse(raw));
    } catch {
      reject(new ValidationError('请求体不是合法 JSON'));
    }
  });
  req.on('error', reject);
});

export function createApp(service) {
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    try {
      if (req.method === 'GET' && pathname === '/health') {
        return json(res, 200, { ok: true });
      }

      if (req.method === 'GET' && pathname === '/staff/windows') {
        return json(res, 200, { windows: service.staffWindows() });
      }

      const meterMatch = pathname.match(/^\/staff\/metering(?:\/([^/]+))?$/);
      if (req.method === 'GET' && meterMatch) {
        return json(res, 200, meterMatch[1]
          ? service.staffMetering(decodeURIComponent(meterMatch[1]))
          : { windows: service.staffMetering() });
      }

      const tenantMatch = pathname.match(/^\/tenants\/([^/]+)\/activities$/);
      if (req.method === 'GET' && tenantMatch) {
        const view = service.tenantView(decodeURIComponent(tenantMatch[1]));
        return json(res, 200, { tenant: decodeURIComponent(tenantMatch[1]), contracts: view });
      }

      if (req.method === 'GET' && pathname === '/bills') {
        return json(res, 200, { bills: service.bills() });
      }

      const billMatch = pathname.match(/^\/bills\/([^/]+)$/);
      if (req.method === 'GET' && billMatch) {
        return json(res, 200, service.bill(decodeURIComponent(billMatch[1])));
      }

      if (req.method === 'GET' && pathname === '/reconciliations') {
        return json(res, 200, { reconciliations: service.reconciliations() });
      }

      if (req.method === 'GET' && pathname === '/capacity-trail') {
        return json(res, 200, { reports: service.capacityTrail() });
      }

      if (req.method === 'POST' && pathname === '/ingest') {
        const body = await readBody(req);
        return json(res, 202, service.ingest(body));
      }

      return json(res, 404, { error: `无此路由：${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof ValidationError) {
        return json(res, 400, { error: err.message, details: err.details });
      }
      return json(res, 500, { error: err.message ?? '内部错误' });
    }
  });
}

export async function startServer(recordsFile, port = Number(process.env.PORT ?? 8080)) {
  const service = await createServiceFromFile(recordsFile);
  const app = createApp(service);
  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => resolve({ server, port: server.address().port }));
    server.on('error', reject);
  });
}

// 直接运行时启动服务：node src/server.mjs [records.json 路径]
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2] ?? new URL('../records.json', import.meta.url);
  const { server, port } = await startServer(file);
  console.log(`冰场经营服务已监听 http://localhost:${port}`);
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
