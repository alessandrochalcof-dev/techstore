// TLS de los saltos internos: solo se conecta quien valida el certificado con la CA de TechStore.
// Los puertos publicados en localhost usan los mismos certificados (SAN localhost).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rootCertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import amqp from 'amqplib';
import pg from 'pg';
import { compose } from './stack.mjs';

const CA = readFileSync(
  fileURLToPath(new URL('../../infra/certs/ca.crt', import.meta.url)),
  'utf8',
);
// Otra CA cualquiera (las raíces públicas del sistema): no firmó nuestros certificados.
const OTHER_CA = rootCertificates.join('\n');

describe('TLS hacia PostgreSQL', () => {
  const connect = async (ssl) => {
    const client = new pg.Client({
      host: 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: 'catalog_db',
      ssl,
      connectionTimeoutMillis: 5000,
    });
    try {
      await client.connect();
      return (await client.query('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()'))
        .rows[0].ssl;
    } finally {
      await client.end().catch(() => {});
    }
  };

  it('con la CA de TechStore conecta cifrado (verify-full)', async () => {
    assert.equal(await connect({ ca: CA, rejectUnauthorized: true }), true);
  });

  it('sin TLS el servidor rechaza la conexión', async () => {
    await assert.rejects(connect(false), /no encryption|pg_hba/);
  });

  it('sin la CA correcta el cliente no puede conectar', async () => {
    await assert.rejects(connect({ ca: OTHER_CA, rejectUnauthorized: true }), /certificate/);
    await assert.rejects(connect({ rejectUnauthorized: true }), /certificate/);
  });
});

describe('TLS hacia RabbitMQ (amqps)', () => {
  const port = Number(process.env.RABBITMQ_TLS_PORT ?? 5671);
  const auth = `${encodeURIComponent(process.env.RABBITMQ_USER)}:${encodeURIComponent(process.env.RABBITMQ_PASSWORD)}`;
  const connect = async (url, socketOptions) => {
    const conn = await amqp.connect(url, { timeout: 5000, ...socketOptions });
    await conn.close();
  };

  it('con la CA de TechStore conecta por amqps', async () => {
    await connect(`amqps://${auth}@localhost:${port}`, { ca: [CA] });
  });

  it('sin la CA correcta el cliente no puede conectar', async () => {
    await assert.rejects(
      connect(`amqps://${auth}@localhost:${port}`, { ca: [OTHER_CA] }),
      /certificate/,
    );
    await assert.rejects(connect(`amqps://${auth}@localhost:${port}`, {}), /certificate/);
  });

  it('no hay listener AMQP en claro: solo amqp/ssl en 5671', () => {
    const out = compose(
      'exec',
      '-T',
      'rabbitmq',
      'rabbitmq-diagnostics',
      '-q',
      'listeners',
    ).toString();
    assert.match(out, /port: 5671, protocol: amqp\/ssl/);
    assert.doesNotMatch(out, /port: 5672/);
  });
});

describe('gRPC Order → Inventory con TLS', () => {
  // Se ejecuta dentro del contenedor de Order (red interna; 50051 no se publica).
  const probe = `
    const grpc = require('@grpc/grpc-js');
    const ca = require('fs').readFileSync('/etc/techstore/tls/ca.crt');
    const other = Buffer.from(require('tls').rootCertificates.join('\\n'));
    const tryCreds = (creds) => new Promise((res) => {
      const c = new grpc.Client('inventory:50051', creds);
      c.waitForReady(Date.now() + 3000, (err) => { c.close(); res(!err); });
    });
    (async () => console.log(JSON.stringify({
      ca: await tryCreds(grpc.credentials.createSsl(ca)),
      otherCa: await tryCreds(grpc.credentials.createSsl(other)),
      plaintext: await tryCreds(grpc.credentials.createInsecure()),
    })))();`;

  it('solo conecta quien valida con la CA de TechStore', () => {
    const out = JSON.parse(compose('exec', '-T', 'order', 'node', '-e', probe).toString());
    assert.deepEqual(out, { ca: true, otherCa: false, plaintext: false });
  });
});

describe('HTTPS en los servicios (Kong → servicios)', () => {
  // Desde el contenedor de Order: con NODE_EXTRA_CA_CERTS confía en la CA; sin ella, no.
  const probe = `
    const urls = ['https://catalog:8080/health', 'https://notification:3000/health', 'https://payment:3000/health'];
    const ok = (u) => fetch(u).then((r) => r.ok, () => false);
    (async () => console.log(JSON.stringify(await Promise.all(urls.map(ok)))))();`;
  const plain = `
    const urls = ['http://catalog:8080/health', 'http://notification:3000/health'];
    const ok = (u) => fetch(u).then((r) => r.ok, () => false);
    (async () => console.log(JSON.stringify(await Promise.all(urls.map(ok)))))();`;
  const run = (env, code) =>
    JSON.parse(compose('exec', '-T', 'order', 'env', ...env, 'node', '-e', code).toString());

  it('con la CA de TechStore responden por HTTPS', () => {
    assert.deepEqual(run([], probe), [true, true, true]);
  });

  it('sin la CA el certificado no se acepta', () => {
    assert.deepEqual(run(['-u', 'NODE_EXTRA_CA_CERTS'], probe), [false, false, false]);
  });

  it('en claro (HTTP) no responden', () => {
    assert.deepEqual(run([], plain), [false, false]);
  });
});
