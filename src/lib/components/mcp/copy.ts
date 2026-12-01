import { toast } from '#lib/components/ui';

/** Copia al portapapeles y avisa con un toast; devuelve si se pudo copiar. */
export async function copyToClipboard(
  text: string,
  successTitle: string,
  failureTitle: string,
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successTitle);
    return true;
  } catch {
    toast.error(failureTitle);
    return false;
  }
}
