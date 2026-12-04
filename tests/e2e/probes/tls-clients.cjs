// Se ejecuta DENTRO del contenedor de Order (red interna; Postgres y RabbitMQ no se publican).
// Intenta conectar con distintas configuraciones TLS e imprime { caso: conecta? } en JSON.
const { readFileSync } = require('node:fs');
const { rootCertificates } = require('node:tls');
const pg = require('pg');
const amqp = require('amqplib');

const CA = readFileSync('/etc/techstore/tls/ca.crt', 'utf8');
const OTHER_CA = rootCertificates.join('\n'); // raíces públicas: no firmaron nuestros certificados
const { DB_USER, DB_PASSWORD, AMQP_URL } = process.env;

async function pgConnects(ssl) {
  const client = new pg.Client({
    host: 'postgres',
    user: DB_USER,
    password: DB_PASSWORD,
    database: 'orders_db',
    ssl,
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    const r = await client.query('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
    return r.rows[0].ssl === true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

async function amqpConnects(url, opts) {
  try {
    const conn = await amqp.connect(url, { timeout: 5000, ...opts });
    await conn.close();
    return true;
  } catch {
    return false;
  }
}

(async () => {
  const plainAmqp = AMQP_URL.replace('amqps://', 'amqp://').replace(':5671', ':5672');
  console.log(
    JSON.stringify({
      pgVerifyFull: await pgConnects({ ca: CA, rejectUnauthorized: true }),
      pgOtherCa: await pgConnects({ ca: OTHER_CA, rejectUnauthorized: true }),
      pgSslDisable: await pgConnects(false),
      amqpsCa: await amqpConnects(AMQP_URL, { ca: [CA] }),
      amqpsOtherCa: await amqpConnects(AMQP_URL, { ca: [OTHER_CA] }),
      amqpPlain: await amqpConnects(plainAmqp, {}),
    }),
  );
})();
