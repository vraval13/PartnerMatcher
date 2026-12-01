import { createClient } from "@/lib/supabase/server";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(_request: Request, context: Context) {
  const db = await createClient();
  const {
    data: { user },
    error: authError,
  } = await db.auth.getUser();

  if (authError || !user) {
    return Response.json({ error: "Sign in required." }, { status: 401 });
  }

  const { id } = await context.params;

  const { data, error } = await db
    .from("notifications")
    .update({ is_read: true })
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id,is_read")
    .maybeSingle();

  if (error) {
    return Response.json({ error: "Unable to update notification." }, { status: 503 });
  }

  if (!data) {
    return Response.json({ error: "Notification not found." }, { status: 404 });
  }

  return Response.json({ notification: data });
}
