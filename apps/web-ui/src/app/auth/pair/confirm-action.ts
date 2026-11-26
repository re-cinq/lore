"use server";
import { redirect } from "next/navigation";
import { resolveLoreApiConfig, bearerHeaders } from "@/lib/lore-api-config";

/** Confirms a pairing code with the signed-in person's session, then returns to the page with the outcome. */
export async function confirmPairing(formData: FormData): Promise<void> {
  const code = String(formData.get("code") ?? "");
  const config = await resolveLoreApiConfig();
  let confirmed = false;

  if (config && code) {
    const res = await fetch(`${config.apiUrl}/api/auth/pairings/confirm`, {
      method: "POST",
      headers: { ...bearerHeaders(config), "content-type": "application/json" },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(15_000),
    });

    confirmed = res.ok;
  }
  redirect(
    `/auth/pair?code=${encodeURIComponent(code)}&done=${confirmed ? "1" : "0"}`,
  );
}
