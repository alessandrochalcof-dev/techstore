// alert-logger: receptor webhook de Alertmanager. Registra cada alerta en una línea JSON en
// stdout y simula el correo al equipo de guardia (no se envía nada). Solo HTTPS.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';

const PORT = Number(process.env.PORT ?? 8443);
const EMAIL_TO = process.env.ALERT_EMAIL_TO ?? 'guardia@techstore.dev';
const MAX_BODY = 1024 * 1024;

const log = (level, message, fields = {}) =>
  process.stdout.write(
    `${JSON.stringify({ time: new Date().toISOString(), level, service: 'alert-logger', message, ...fields })}\n`,
  );

function handleWebhook(payload, correlationId) {
  for (const alert of payload.alerts ?? []) {
    const fields = {
      correlationId,
      status: alert.status,
      alertname: alert.labels?.alertname,
      severity: alert.labels?.severity,
      alertService: alert.labels?.service ?? alert.labels?.job,
      instance: alert.labels?.instance,
      summary: alert.annotations?.summary,
      startsAt: alert.startsAt,
      endsAt: alert.status === 'resolved' ? alert.endsAt : undefined,
      fingerprint: alert.fingerprint,
      groupKey: payload.groupKey,
    };
    log(alert.status === 'firing' ? 'WARN' : 'INFO', 'alerta', fields);
    log('INFO', 'correo simulado', {
      correlationId,
      to: EMAIL_TO,
      subject: `[${alert.status.toUpperCase()}] ${fields.alertname}: ${fields.summary ?? ''}`,
    });
  }
}

const server = createServer(
  {
    cert: readFileSync('/etc/techstore/tls/server.crt'),
    key: readFileSync('/etc/techstore/tls/server.key'),
    minVersion: 'TLSv1.2',
  },
  (req, res) => {
    const correlationId = req.headers['x-correlation-id'] ?? crypto.randomUUID();
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
      return;
    }
    if (req.method !== 'POST' || req.url !== '/alerts') {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      try {
        handleWebhook(JSON.parse(Buffer.concat(chunks).toString('utf8')), correlationId);
        res.writeHead(200).end();
      } catch (err) {
        log('ERROR', 'webhook inválido', { correlationId, error: String(err) });
        res.writeHead(400).end();
      }
    });
  },
);

server.listen(PORT, () => log('INFO', 'alert-logger escuchando', { port: PORT }));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
