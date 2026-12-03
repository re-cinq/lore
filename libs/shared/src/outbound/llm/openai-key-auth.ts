// How an OpenAI-compatible request carries its key: `Authorization: Bearer`, or the raw key in the header `OPENAI_API_KEY_HEADER` names, for an API gateway that refuses Bearer.

export interface OpenAiKeyAuth {
  headers: Record<string, string>;
  redirect: RequestRedirect;
}

/** fetch drops `Authorization` on a cross-origin redirect but keeps any other header, so a key in its own header refuses redirects rather than hand the key to another host. */
export function openAiKeyAuth(apiKey: string, header?: string): OpenAiKeyAuth {
  const name = header?.trim();

  if (!name) {
    return {
      headers: { Authorization: `Bearer ${apiKey}` },
      redirect: "follow",
    };
  }

  return { headers: { [name]: apiKey }, redirect: "error" };
}
