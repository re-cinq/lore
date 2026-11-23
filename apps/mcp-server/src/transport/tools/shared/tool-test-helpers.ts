import { z } from "zod";
import type { ServerMode } from "./repo-scope.js";

export type ToolHandler = (args: Record<string, unknown>) => Promise<{
  content: { type: string; text: string }[];
}>;

type Register = (server: never, mode: ServerMode) => void;

/** The handlers as registered, called directly: the arguments are not checked. */
export function toolHandlers(
  register: Register,
  mode: ServerMode,
): Record<string, ToolHandler> {
  return registeredTools(register, mode, (handler) => handler);
}

/** Like `toolHandlers`, but each call first passes the arguments through the schema the tool registered, as the MCP server does. A refused argument rejects, and the handler is not reached. */
export function checkedToolHandlers(
  register: Register,
  mode: ServerMode,
): Record<string, ToolHandler> {
  return registeredTools(
    register,
    mode,
    (handler, schema) => async (args) =>
      handler(objectSchemaOf(schema).parse(args)),
  );
}

type ToolSchema = z.ZodRawShape | z.ZodObject;
type Wrap = (handler: ToolHandler, schema: ToolSchema) => ToolHandler;

function objectSchemaOf(schema: ToolSchema): z.ZodObject {
  return schema instanceof z.ZodObject ? schema : z.object(schema);
}

/** Every tool `register` adds, each handler passed through `wrap` with the schema it was registered with. */
function registeredTools(
  register: Register,
  mode: ServerMode,
  wrap: Wrap,
): Record<string, ToolHandler> {
  const handlers: Record<string, ToolHandler> = {};

  register(fakeServerOf(handlers, wrap) as never, mode);

  return handlers;
}

/** Takes both ways a tool registers: `tool(name, description, shape, handler)` and `registerTool(name, { inputSchema }, handler)`. */
function fakeServerOf(handlers: Record<string, ToolHandler>, wrap: Wrap) {
  return {
    tool(
      toolName: string,
      _desc: string,
      schema: z.ZodRawShape,
      handler: ToolHandler,
    ) {
      handlers[toolName] = wrap(handler, schema);
    },
    registerTool(
      toolName: string,
      config: { inputSchema: ToolSchema },
      handler: ToolHandler,
    ) {
      handlers[toolName] = wrap(handler, config.inputSchema);
    },
  };
}
