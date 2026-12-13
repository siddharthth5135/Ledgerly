import { zipSync, strToU8 } from "fflate";
import { parseMoney, parseGst, parseShopSheet, parseXlsx } from "../src/lib/shop-sheet.ts";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

assert(parseMoney("₹1,400.50") === 1400.5, "indian comma price");
assert(parseMoney("1,40,000") === 140000, "lakh grouping");
assert(parseGst("18%") === 18, "gst percent sign");
assert(parseGst("0.18") === 18, "gst fraction");

const tabs = parseShopSheet(
  "Item Name\tHSN\tSelling Price\tPurchase Price\tCurrent Stock\nGroundnut 500 g\t2008\t₹90\t70\t12\nRice 1 kg\t1006\t60\t48\t"
);
assert(tabs.items.length === 2, "tab rows");
assert(tabs.items[0].name === "Groundnut 500 g", "tab name");
assert(tabs.items[0].sale === 90, "tab sale");
assert(tabs.items[0].stock === 12, "tab stock");
assert(tabs.items[1].stock === undefined, "blank stock must not wipe");
assert(tabs.items[1].sale === 60, "second sale");

const quoted = parseShopSheet('"Rice, premium",1006,"1,400",1220,5,kg,5%,Local mill,4');
assert(quoted.items.length === 1, "quoted row");
assert(quoted.items[0].name === "Rice, premium", "comma inside name");
assert(quoted.items[0].sale === 1400, "quoted indian price");
assert(quoted.items[0].gst === 5, "gst with percent");

const plate = parseShopSheet("Name plate,7317,120,80,4,pcs,18,Local,2");
assert(plate.items.length === 1 && plate.items[0].name === "Name plate", "name plate is an item");

const vyapar = parseShopSheet("Particulars;HSN/SAC;Sale Price;GST %\nSoap carton;3401;900;18%");
assert(vyapar.items[0].name === "Soap carton", "semicolon particulars");
assert(vyapar.items[0].sale === 900, "semicolon sale");
assert(vyapar.items[0].stock === undefined, "missing stock column");
assert(vyapar.items[0].hsn === "3401", "hsn slash header");

const shared = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4"><si><t>Item Name</t></si><si><t>Selling Price</t></si><si><t>Groundnut 500 g</t></si><si><t>Stock</t></si></sst>`;
const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>90</v></c><c r="C2"><v>12</v></c></row></sheetData></worksheet>`;
const packed = zipSync({
  "xl/sharedStrings.xml": strToU8(shared),
  "xl/worksheets/sheet1.xml": strToU8(sheet),
});
const fromXlsx = parseXlsx(packed);
assert(fromXlsx.items.length === 1, "xlsx row");
assert(fromXlsx.items[0].name === "Groundnut 500 g", "xlsx name");
assert(fromXlsx.items[0].sale === 90, "xlsx sale");
assert(fromXlsx.items[0].stock === 12, "xlsx stock");

console.log("shop sheet ok");
