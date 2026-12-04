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
