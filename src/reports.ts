/** Reading the tab-separated reports that Apple generates. */

export interface SalesSummary {
  /** The days that the report covers. */
  from?: string
  to?: string
  units: number
  /** What Apple pays for these sales, by currency. Apple doesn't convert them. */
  proceeds: Record<string, number>
  products: {
    title: string
    sku: string
    /** Apple's code for what was sold or downloaded, such as `1F` or `IAY`. */
    type: string
    units: number
    proceeds: Record<string, number>
  }[]
}

function parseReport(text: string): Record<string, string>[] {
  const [header, ...lines] = text.split(/\r?\n/).filter((line) => line.trim())
  if (!header) return []
  const columns = header.split('\t').map((column) => column.trim())
  return lines.map((line) => {
    const cells = line.split('\t')
    return Object.fromEntries(columns.map((column, index) => [column, (cells[index] ?? '').trim()]))
  })
}

/** Totals of a Sales Summary report. Its proceeds are for one unit, so they count per unit. */
export function summariseSales(text: string): SalesSummary {
  const rows = parseReport(text)
  const summary: SalesSummary = {
    from: rows[0]?.['Begin Date'],
    to: rows[0]?.['End Date'],
    units: 0,
    proceeds: {},
    products: [],
  }
  for (const row of rows) {
    const units = Number(row.Units) || 0
    const amount = units * (Number(row['Developer Proceeds']) || 0)
    const currency = row['Currency of Proceeds']
    const type = row['Product Type Identifier']

    let product = summary.products.find((other) => other.sku === row.SKU && other.type === type)
    if (!product) {
      product = { title: row.Title, sku: row.SKU, type, units: 0, proceeds: {} }
      summary.products.push(product)
    }
    for (const total of [summary, product]) {
      total.units += units
      if (amount) total.proceeds[currency] = (total.proceeds[currency] ?? 0) + amount
    }
  }
  summary.products.sort((a, b) => b.units - a.units)
  return summary
}

/** Joins the parts of a report, which each start with the same header. */
export function joinSegments(segments: string[]): string {
  const [first = '', ...rest] = segments.map((segment) => segment.trimEnd())
  return [first, ...rest.map((segment) => segment.slice(segment.indexOf('\n') + 1))].join('\n')
}
