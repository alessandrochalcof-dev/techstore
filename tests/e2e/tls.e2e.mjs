// TLS de los saltos internos: solo se conecta quien valida el certificado con la CA de TechStore.
// Las sondas corren dentro de la red de Docker: los puertos internos no se publican al host.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { COMPOSE, ROOT, compose } from './stack.mjs';

describe('TLS hacia PostgreSQL y RabbitMQ (desde la red interna)', () => {
  // Postgres y RabbitMQ no se publican al host: la sonda corre en el contenedor de Order.
  const probe = () =>
    JSON.parse(
      execFileSync('docker', [...COMPOSE, 'exec', '-T', 'order', 'node', '-'], {
        cwd: ROOT,
        input: readFileSync(new URL('./probes/tls-clients.cjs', import.meta.url)),
      }).toString(),
    );
  let r;

  it('con la CA de TechStore conectan cifrados (Postgres verify-full, amqps)', () => {
    r = probe();
    assert.equal(r.pgVerifyFull, true);
    assert.equal(r.amqpsCa, true);
  });

  it('sin la CA correcta no conectan', () => {
    assert.equal(r.pgOtherCa, false);
    assert.equal(r.amqpsOtherCa, false);
  });

  it('sin TLS (sslmode=disable, amqp:// en 5672) no conectan', () => {
    assert.equal(r.pgSslDisable, false);
    assert.equal(r.amqpPlain, false);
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
