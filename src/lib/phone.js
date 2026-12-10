/**
 * Turns a phone number into a dialable form.
 * Accepts +91 numbers, 10-digit Indian numbers and numbers with a leading 0
 * (STD landlines). Returns null when the value is empty or not a valid number.
 */
export function normalizePhone(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  let international;
  if (text.startsWith('+')) international = digits;
  else if (digits.length === 10) international = `91${digits}`;
  else if (digits.length === 11 && digits.startsWith('0')) international = `91${digits.slice(1)}`;
  else if (digits.length === 12 && digits.startsWith('91')) international = digits;
  else return null;
  if (international.length < 8 || international.length > 15) return null;

  let display = `+${international}`;
  const mobile = /^91(\d{5})(\d{5})$/.exec(international);
  if (mobile) display = `+91 ${mobile[1]} ${mobile[2]}`;
  else if (international.startsWith('91')) display = `+91 ${international.slice(2)}`;

  return { dial: `+${international}`, digits: international, display };
}
