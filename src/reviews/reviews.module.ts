import { Module } from '@nestjs/common';
import { CrewModule } from '../crew/crew.module.js';
import { GithubModule } from '../github/github.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

@Module({
  imports: [CrewModule, GithubModule, LlmModule],
  controllers: [ReviewsController],
  providers: [ReviewsService],
  exports: [ReviewsService],
})
export class ReviewsModule {}
