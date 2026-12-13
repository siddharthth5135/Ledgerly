export type Vendor = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  state: string | null;
  pan: string | null;
  address: string | null;
  contact_person: string | null;
  payment_days: number;
  balance: string;
  bills: number;
  last_bill: string | null;
};

export type ShopItem = {
  id: string;
  name: string;
  unit: string | null;
  hsn: string | null;
  purchase_rate: string;
  default_rate: string;
  gst_percent: string;
  stock_qty: string;
  reorder_level: string;
  track_stock: boolean;
  track_batch: boolean;
  track_serial: boolean;
  pack_unit: string | null;
  pack_size: string | null;
  barcode: string | null;
  supplier_name: string | null;
};

export type BillRow = {
  id: string;
  number: string;
  status: string;
  total: string;
  amount_paid: string;
  bill_date: string;
  due_date: string | null;
  vendor_bill_no: string | null;
  source: string;
  supplier: string;
  order_number: string | null;
  can_cancel: boolean;
};

export type OrderRow = {
  id: string;
  number: string;
  status: string;
  notes: string | null;
  total: string;
  order_date: string;
  expected_date: string | null;
  sent_via: string | null;
  supplier_id: string | null;
  supplier: string | null;
  lines: number;
  bill_number: string | null;
};

export type Suggestion = {
  itemId: string;
  name: string;
  unit: string | null;
  stock: number;
  reorderLevel: number;
  onOrder: number;
  sold30: number;
  suggested: number;
  rate: number;
  gst: number;
  supplierId: string | null;
  supplierName: string | null;
};

export type Home = {
  warehouses: { id: string; name: string; is_default: boolean }[];
  suppliers: Vendor[];
  bills: BillRow[];
  moves: {
    created_at: string;
    reason: string;
    qty_delta: string;
    stock_after: string;
    note: string | null;
    item: string;
    warehouse: string | null;
    batch_no: string | null;
    serial_no: string | null;
  }[];
  orders: OrderRow[];
  returns: { id: string; number: string; total: string; credited: string; notes: string | null; created_at: string }[];
  lists: { id: string; name: string }[];
  rates: { price_list_id: string; item: string; rate: string }[];
  openInvoices: { id: string; number: string; customer_name: string; total_amount: string; amount_received: string; status: string }[];
  batches: { item: string; batch_no: string; expiry_date: string | null; qty: string; warehouse: string }[];
  stock: { warehouse: string; item: string; qty: string; unit: string | null }[];
  profit: { taxable: number; cogs: number; gross: number; bills: number };
  suggestions: Suggestion[];
  accounts: { id: string; name: string; kind: string; is_default: boolean }[];
};

/** Lines handed to the bill editor from a PO or a scanned bill. */
export type BillDraft = {
  id?: string;
  orderId?: string;
  orderNumber?: string;
  supplierId?: string;
  vendorBillNo?: string;
  billDate?: string;
  dueDate?: string;
  warehouseId?: string;
  notes?: string;
  source?: "scan";
  lines: {
    itemId: string;
    qty: string;
    rate: string;
    gst: string;
    asPack?: boolean;
    batchNo?: string;
    expiry?: string;
    serials?: string;
    scanned?: string;
  }[];
};

export type Post = (body: Record<string, unknown>) => Promise<Record<string, unknown> | null>;

export function fmtDate(d: string | null | undefined) {
  if (!d) return "—";
  const s = String(d).slice(0, 10);
  const [y, m, day] = s.split("-").map(Number);
  if (!y) return s;
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function waPhone(raw: string | null | undefined) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  return digits;
}
