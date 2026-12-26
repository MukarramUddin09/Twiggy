import { z } from "zod";
import type { UIMessage } from "ai";
import { handleChatRequest } from "@/agent/chat";
import { jsonError, parseJsonBody, requireAuth } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ChatRequestSchema = z.object({
  messages: z.array(z.any()).min(1).max(100),
  session_id: z.string().min(1).max(80).default("default"),
  action: z.enum(["confirm", "cancel"]).optional(),
});

export async function POST(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const body = await parseJsonBody(req, ChatRequestSchema);
    return await handleChatRequest({
      userId: session.userId,
      sessionId: body.session_id,
      messages: body.messages as UIMessage[],
      action: body.action,
      reqUrl: req.url,
    });
  } catch (err) {
    return jsonError(err);
  }
}
