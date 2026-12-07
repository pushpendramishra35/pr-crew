import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { createReviewSchema, type CreateReviewInput } from './reviews.schemas.js';
import { ReviewsService } from './reviews.service.js';

@Controller('api')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('meta')
  meta() {
    return this.reviews.meta();
  }

  @Post('reviews')
  @HttpCode(202)
  start(@Body({ schema: createReviewSchema }) body: CreateReviewInput) {
    return this.reviews.start(body);
  }

  @Get('reviews/:id')
  get(@Param('id') id: string) {
    return this.reviews.snapshot(id);
  }

  @Delete('reviews/:id')
  cancel(@Param('id') id: string) {
    return this.reviews.cancel(id);
  }

  /** Live progress. The stream replays from the first event and closes when the run ends. */
  @Sse('reviews/:id/events')
  events(@Param('id') id: string): Observable<MessageEvent> {
    return this.reviews.events(id).pipe(map((event) => ({ id: String(event.seq), data: event })));
  }
}
