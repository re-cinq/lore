/** The one clipboard writer; answers whether the text was copied. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    // clipboard API is unavailable on insecure origins
    return false;
  }
}
