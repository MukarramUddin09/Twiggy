import { mcpHandler } from "@/mcp/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export { mcpHandler as GET, mcpHandler as POST, mcpHandler as DELETE };
