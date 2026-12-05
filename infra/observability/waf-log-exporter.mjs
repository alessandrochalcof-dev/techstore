// waf-log-exporter: el WAF envía por syslog (UDP, red interna) el código de estado de cada
// respuesta; aquí se cuentan y se exponen en /metrics (HTTPS) como
// techstore_waf_responses_total{status}. Un 403 es una petición bloqueada por ModSecurity.
// nginx-prometheus-exporter (stub_status) no distingue códigos de estado.
import { createSocket } from 'node:dgram';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';

const SYSLOG_PORT = Number(process.env.SYSLOG_PORT ?? 5514);
const METRICS_PORT = Number(process.env.METRICS_PORT ?? 9114);
const counts = new Map();
let malformed = 0;

const log = (level, message, fields = {}) =>
  process.stdout.write(
    `${JSON.stringify({ time: new Date().toISOString(), level, service: 'waf-log-exporter', message, ...fields })}\n`,
  );

// Mensaje syslog de nginx: "<pri>... waf: 403". Solo se acepta un código HTTP de 3 dígitos
// (cardinalidad acotada aunque llegue basura al puerto).
const udp = createSocket('udp4');
udp.on('message', (msg) => {
  const match = /:\s*([1-5][0-9]{2})\s*$/.exec(msg.toString('utf8'));
  if (!match) {
    malformed += 1;
    return;
  }
  counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
});
udp.bind(SYSLOG_PORT, () => log('INFO', 'syslog escuchando', { port: SYSLOG_PORT }));

function metrics() {
  const lines = [
    '# HELP techstore_waf_responses_total Respuestas del WAF por código de estado (403 = bloqueo)',
    '# TYPE techstore_waf_responses_total counter',
  ];
  for (const [status, n] of [...counts].sort()) {
    lines.push(`techstore_waf_responses_total{service="waf",status="${status}"} ${n}`);
  }
  lines.push(
    '# HELP techstore_waf_log_malformed_total Mensajes de syslog descartados por formato',
    '# TYPE techstore_waf_log_malformed_total counter',
    `techstore_waf_log_malformed_total{service="waf"} ${malformed}`,
  );
  return `${lines.join('\n')}\n`;
}

const server = createServer(
  {
    cert: readFileSync('/etc/techstore/tls/server.crt'),
    key: readFileSync('/etc/techstore/tls/server.key'),
    minVersion: 'TLSv1.2',
  },
  (req, res) => {
    if (req.method === 'GET' && req.url === '/metrics') {
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' }).end(metrics());
    } else if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
    } else {
      res.writeHead(404).end();
    }
  },
);
server.listen(METRICS_PORT, () => log('INFO', '/metrics escuchando', { port: METRICS_PORT }));
process.on('SIGTERM', () => {
  udp.close();
  server.close(() => process.exit(0));
});
