import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { CrewService } from './crew.service.js';

@Module({
  imports: [LlmModule],
  providers: [CrewService],
  exports: [CrewService],
})
export class CrewModule {}
