import { postbusSkillMarkdown } from "@/modules/merchant-api/skill";

export function GET() {
  return new Response(postbusSkillMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": 'inline; filename="postbus-skill.md"',
      "Cache-Control": "public, max-age=300",
    },
  });
}
