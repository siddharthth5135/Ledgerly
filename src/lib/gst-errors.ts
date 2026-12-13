/** Turn NIC error text into a sentence a trader can act on. The original text is kept. */
export function explainNicError(raw: string | null | undefined): string {
  const text = String(raw || "").replace(/\s+/g, " ").trim();
  if (!text) return "The government portal did not accept this request.";
  const low = text.toLowerCase();

  if (/public key|einvoice_public_key|ewb_public_key/.test(low)) {
    return "The server is missing NIC's public key. Add it once in the platform environment, then try again.";
  }
  if (/invalid token|auth token|token expired|2150/.test(low) && /token/.test(low)) {
    return "The portal login expired. Quill will sign in again. If this repeats, check the API username and password in Settings.";
  }
  if (/duplicate|already generated|already exists|irn is already/.test(low)) {
    return "This invoice number is already registered for this GSTIN and year. Open the existing IRN, or issue the bill on a new number.";
  }
  if (/pin.?code|pincode|pin code/.test(low)) {
    return "The portal rejected a pincode. Seller and buyer each need a real 6-digit PIN, and the city must match that PIN.";
  }
  if (/hsn|sac/.test(low)) {
    return "The portal rejected an HSN or SAC. Use the code from your item master: 6 digits when turnover is above ₹5 crore, 4 digits below that.";
  }
  if (/cancel.*24|24 hour|cancellation time/.test(low)) {
    return "The 24-hour cancel window has closed. Issue a credit note for this bill. The credit note gets its own IRN.";
  }
  if (/distance/.test(low)) {
    return "Type the distance in kilometres, or leave it blank on an e-Way bill created from the IRN so the portal fills the pin-to-pin distance.";
  }
  if (/vehicle/.test(low)) {
    return "Enter the vehicle number as it is on the number plate, with no spaces. Road transport needs it before the goods leave.";
  }
  if (/gstin/.test(low) && /invalid|not found|incorrect/.test(low)) {
    return "The portal does not recognise one of the GSTINs. Check the seller GSTIN in business details and the buyer GSTIN on the customer.";
  }
  if (/schema|mandatory|cannot be empty|is required|invalid value/.test(low)) {
    return `The invoice is missing a field the portal requires. ${text}`;
  }
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}
