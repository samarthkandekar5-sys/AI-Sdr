import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { syncClientReplies } from "@/lib/email/imap-replies";

export const maxDuration = 60;

type Context = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: Context) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  }
  try {
    const { data: client, error } = await createAdminClient().from("clients").select("*").eq("id", id).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Client not found." }, { status: 404 });

    const summary = await syncClientReplies(client);
    return NextResponse.json({ summary });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
