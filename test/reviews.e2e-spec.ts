import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';

function parseSse(text: string): Array<Record<string, any>> {
  return text
    .split('\n\n')
    .map((block) =>
      block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n'),
    )
    .filter(Boolean)
    .map((data) => JSON.parse(data));
}

describe('Reviews API (demo mode)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    delete process.env.OPENROUTER_API_KEY;
    process.env.CREW_MODE = 'demo';
    process.env.CREW_DEMO_SPEED = '0';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/meta describes the crew', async () => {
    const res = await request(app.getHttpServer()).get('/api/meta').expect(200);
    expect(res.body.mode).toBe('demo');
    expect(res.body.agents.map((a: { id: string }) => a.id)).toEqual([
      'triage',
      'security',
      'correctness',
      'performance',
      'maintainability',
      'verifier',
      'lead',
    ]);
  });

  it('reviews the sample PR and streams progress', async () => {
    const started = await request(app.getHttpServer())
      .post('/api/reviews')
      .send({ source: 'sample' })
      .expect(202);
    const { id } = started.body;
    expect(id).toEqual(expect.any(String));

    const stream = await request(app.getHttpServer())
      .get(`/api/reviews/${id}/events`)
      .buffer(true)
      .parse((res, done) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => done(null, text));
      })
      .expect(200)
      .expect('content-type', /text\/event-stream/);

    const events = parseSse(stream.body as string);
    expect(events[0].type).toBe('run.started');
    expect(events.at(-1)?.type).toBe('run.completed');
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.filter((e) => e.type === 'agent.completed')).toHaveLength(7);

    const snapshot = await request(app.getHttpServer()).get(`/api/reviews/${id}`).expect(200);
    expect(snapshot.body.status).toBe('completed');
    expect(snapshot.body.result.review.verdict).toBe('request_changes');
    expect(snapshot.body.result.findings).toHaveLength(11);
  });

  it.each([
    [{}, 'missing source'],
    [{ source: 'github' }, 'missing prUrl'],
    [{ source: 'diff', diff: 42 }, 'wrong type'],
    [{ source: 'carrier-pigeon' }, 'unknown source'],
  ])('rejects %j (%s)', async (body, _reason) => {
    await request(app.getHttpServer()).post('/api/reviews').send(body).expect(400);
  });

  it('only replays the sample PR in demo mode', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/reviews')
      .send({ source: 'github', prUrl: 'https://github.com/nestjs/nest/pull/1' })
      .expect(400);
    expect(res.body.message).toMatch(/Demo mode/);
  });

  it('returns 404 for unknown runs', async () => {
    await request(app.getHttpServer()).get('/api/reviews/nope').expect(404);
    await request(app.getHttpServer()).get('/api/reviews/nope/events').expect(404);
  });
});
