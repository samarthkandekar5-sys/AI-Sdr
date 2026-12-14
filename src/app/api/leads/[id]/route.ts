import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, context: Context) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid lead id." }, { status: 400 });
  try {
    const { data, error } = await createAdminClient().from("leads").delete().eq("id", id).select("id").maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Lead not found." }, { status: 404 });
    return NextResponse.json({ deleted: true, id: data.id });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
