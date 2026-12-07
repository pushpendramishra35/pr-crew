import { z } from 'zod';
import type { ToolDefinition } from './chat-client.js';

/** A function an agent can call while it works. */
export interface AgentTool<Input = any> {
  name: string;
  description: string;
  schema: z.ZodType<Input>;
  run(input: Input): Promise<string> | string;
}

/** Helper that infers the tool's input type from its Zod schema. */
export function defineTool<Schema extends z.ZodType>(tool: {
  name: string;
  description: string;
  schema: Schema;
  run(input: z.infer<Schema>): Promise<string> | string;
}): AgentTool<z.infer<Schema>> {
  return tool as AgentTool<z.infer<Schema>>;
}

/** Converts a tool (or a submit schema) to an OpenAI-style function definition. */
export function toToolDefinition(tool: {
  name: string;
  description: string;
  schema: z.ZodType;
}): ToolDefinition {
  const { $schema: _ignored, ...parameters } = z.toJSONSchema(tool.schema) as Record<
    string,
    unknown
  >;
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters },
  };
}
