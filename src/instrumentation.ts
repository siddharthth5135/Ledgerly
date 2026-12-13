export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { warmPool } = await import("./lib/db");
    void warmPool();
  } catch (e) {
    console.warn("[instrumentation] DB warm skipped:", e instanceof Error ? e.message : e);
  }
  void import("./lib/invoice-pdf")
    .then((m) => m.warmBrowser())
    .catch(() => undefined);
}
