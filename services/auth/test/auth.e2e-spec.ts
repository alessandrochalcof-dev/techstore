import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup-app';

describe('Auth (integración con Postgres)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('registro → login → /me', async () => {
    const http = request(app.getHttpServer());
    const credentials = { email: 'E2E@TechStore.dev', password: 'Secreta123!' };

    const reg = await http.post('/api/auth/register').send(credentials).expect(201);
    expect(reg.body).toMatchObject({ email: 'e2e@techstore.dev', role: 'customer' });
    expect(reg.body).not.toHaveProperty('passwordHash');

    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send(credentials)
      .expect(200);
    expect(login.body.accessToken).toEqual(expect.any(String));

    const me = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .set('X-Correlation-ID', 'e2e-corr-1')
      .expect(200);
    expect(me.body).toMatchObject({ id: reg.body.id, email: 'e2e@techstore.dev' });
    expect(me.headers['x-correlation-id']).toBe('e2e-corr-1');
  });

  it('valida el DTO y protege /me', async () => {
    const http = () => request(app.getHttpServer());
    await http()
      .post('/api/auth/register')
      .send({ email: 'no-es-email', password: '1' })
      .expect(400);
    await http().get('/api/auth/me').expect(401);
    await http().get('/api/auth/me').set('Authorization', 'Bearer x.y.z').expect(401);
  });

  it('/health responde ok', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
  });
});
