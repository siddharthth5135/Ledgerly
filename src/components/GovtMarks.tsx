import QRCode from "qrcode";

/**
 * Signed QR and IRN that must travel with a registered B2B bill.
 * Rendered with the print and the customer share link.
 */
export async function GovtMarks({
  irn,
  qr,
  ackNo,
  ackDate,
  ewbNumber,
  ewbValidUpto,
  cancelled,
  irnStatus,
}: {
  irn?: string | null;
  qr?: string | null;
  ackNo?: string | null;
  ackDate?: string | null;
  ewbNumber?: string | null;
  ewbValidUpto?: string | null;
  cancelled?: boolean;
  irnStatus?: string | null;
}) {
  if (!irn || cancelled) return null;
  const isDemo =
    String(irnStatus || "").toLowerCase() === "demo" ||
    (typeof qr === "string" && qr.includes('"Demo":true'));
  let src = "";
  if (qr) {
    try {
      src = await QRCode.toDataURL(qr, { errorCorrectionLevel: "L", margin: 1, width: 168 });
    } catch {
      src = "";
    }
  }
  const when = ackDate ? String(ackDate).replace("T", " ").slice(0, 16) : "";
  const until = ewbValidUpto ? String(ewbValidUpto).replace("T", " ").slice(0, 16) : "";

  return (
    <section className="mx-auto mt-3 flex w-[210mm] items-center gap-4 bg-white px-4 py-3 text-black print:mt-0 print:break-inside-avoid">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="Signed e-invoice QR" width={120} height={120} className="h-[120px] w-[120px]" />
      ) : (
        <div className="grid h-[120px] w-[120px] place-items-center border border-black/20 text-center text-[10px]">
          QR stored with the IRN
        </div>
      )}
      <div className="min-w-0 text-[11px] leading-5">
        <p className="font-semibold">
          e-Invoice{isDemo ? " · DEMO (not government)" : ""}
        </p>
        <p className="break-all">IRN {irn}</p>
        {ackNo ? <p>Ack {ackNo}{when ? ` · ${when}` : ""}</p> : null}
        {ewbNumber ? (
          <p>
            e-Way {ewbNumber}
            {until ? ` · valid until ${until}` : ""}
            {isDemo ? " · DEMO" : ""}
          </p>
        ) : null}
      </div>
    </section>
  );
}
