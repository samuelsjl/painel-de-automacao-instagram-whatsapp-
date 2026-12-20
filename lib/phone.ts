// Número de WhatsApp: normalização e exibição amigável.
// Guardado sempre só com dígitos e DDI (ex.: 55889XXXXXXXX);
// exibido como +55 (88) 9XXXX-XXXX quando brasileiro.

export function normalizeWhatsappNumber(value: unknown): string | null {
  if (value == null) return null;
  // ownerJid vem como "55889XXXXXXXX@s.whatsapp.net" e pode trazer
  // sufixo de aparelho ("55889XXXXXXXX:12@s.whatsapp.net").
  const local = String(value).split('@')[0].split(':')[0];
  const digits = local.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

export function formatWhatsappNumber(value: unknown): string | null {
  const digits = normalizeWhatsappNumber(value);
  if (!digits) return null;
  // Brasileiro sem DDI (DDD + 8/9 dígitos): assume 55.
  const full = digits.length <= 11 ? `55${digits}` : digits;
  if (full.startsWith('55') && (full.length === 12 || full.length === 13)) {
    const ddd = full.slice(2, 4);
    const rest = full.slice(4);
    const split = rest.length === 9 ? 5 : 4;
    return `+55 (${ddd}) ${rest.slice(0, split)}-${rest.slice(split)}`;
  }
  return `+${full}`;
}
