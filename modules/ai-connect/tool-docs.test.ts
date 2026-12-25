import { describe, expect, it } from "vitest";
import { AI_TOOL_DOCS } from "@/modules/ai-connect/tool-docs";
import { AI_TOOLS } from "@/modules/ai-connect/tools";

describe("MCP tool docs", () => {
  it("lists every tool with its real inputs", () => {
    const real = AI_TOOLS.map((tool) => {
      const fields = Object.entries(tool.input.shape).map(([name, field]) => ({
        name,
        optional: (field as { safeParse(value: unknown): { success: boolean } }).safeParse(undefined).success,
      }));
      return {
        name: tool.name,
        required: fields.filter((field) => !field.optional).map((field) => field.name).sort(),
        optional: fields.filter((field) => field.optional).map((field) => field.name).sort(),
      };
    });
    const documented = AI_TOOL_DOCS.map(({ name, required = [], optional = [] }) => ({
      name,
      required: [...required].sort(),
      optional: [...optional].sort(),
    }));
    expect(documented).toEqual(real);
  });
});
