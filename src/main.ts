import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { fileURLToPath } from 'node:url';
import { AppModule } from './app.module.js';
import { ReviewsService } from './reviews/reviews.service.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule);
app.useBodyParser('json', { limit: '2mb' });
app.useStaticAssets(fileURLToPath(new URL('../public', import.meta.url)));
app.enableShutdownHooks();

const port = Number(process.env.PORT ?? 3000);
await app.listen(port);

const { mode } = app.get(ReviewsService).meta();
new Logger('PR Crew').log(
  `Listening on http://localhost:${port} ` +
    (mode === 'live'
      ? '(live, using OpenRouter)'
      : '(demo mode: no OPENROUTER_API_KEY, replaying the sample PR)'),
);
