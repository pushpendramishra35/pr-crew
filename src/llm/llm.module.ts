import { Module } from '@nestjs/common';
import { crewConfig, type CrewConfig } from '../config/crew.config.js';
import { DEMO_SCRIPT } from '../demo/demo-script.js';
import { AgentRunner } from './agent-runner.service.js';
import { CHAT_CLIENT, type ChatClient } from './chat-client.js';
import { OpenRouterChatClient } from './openrouter.client.js';
import { ScriptedChatClient } from './scripted.client.js';

/**
 * Picks the chat backend once at boot: OpenRouter when a key is configured,
 * otherwise the recorded demo script. Everything above this module only sees
 * the ChatClient interface.
 */
@Module({
  providers: [
    {
      provide: CHAT_CLIENT,
      inject: [crewConfig.KEY],
      useFactory: (config: CrewConfig): ChatClient => {
        if (config.mode === 'live' && config.openRouter.apiKey) {
          return new OpenRouterChatClient({
            apiKey: config.openRouter.apiKey,
            baseUrl: config.openRouter.baseUrl,
            appUrl: config.openRouter.appUrl,
            appTitle: config.openRouter.appTitle,
            timeoutMs: config.openRouter.timeoutMs,
          });
        }
        return new ScriptedChatClient(DEMO_SCRIPT, config.demo.speed);
      },
    },
    AgentRunner,
  ],
  exports: [AgentRunner, CHAT_CLIENT],
})
export class LlmModule {}
