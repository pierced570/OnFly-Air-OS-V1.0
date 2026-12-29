import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { readSheetFile } from './sheetFile'

const SHEET = 'Source,Date,PO,Client,Route,Operator,Client Invoiced,Operator Paid,Margin,Funded By\nLive,2030-01-05,PO-1,Acme,KAAA → KBBB,Zulu,10,8,2,OFA'

describe('readSheetFile', () => {
  it('finds the sheet and the bills in the export zip, in whatever order they come', async () => {
    const zip = new JSZip()
    zip.file('MISSING_BILLS.csv', 'Date,PO #,Issue\n2030-01-05,PO-1,No bill')
    zip.file('vendor_bills/2030-01-05_PO_#1_Zulu.pdf', 'a bill')
    zip.file('ofa_financials.csv', SHEET)
    const bytes = await zip.generateAsync({ type: 'arraybuffer' })
    const out = await readSheetFile(new File([bytes], 'export.zip'))
    expect(out.text).toBe(SHEET)
    expect([...out.files]).toEqual(['2030-01-05_PO_#1_Zulu.pdf'])
    expect(await (await out.open('2030-01-05_PO_#1_Zulu.pdf'))!.text()).toBe('a bill')
    expect(await out.open('other.pdf')).toBeNull()
  })

  it('reads a plain csv as it is', async () => {
    const out = await readSheetFile(new File([SHEET], 'sheet.csv'))
    expect(out.text).toBe(SHEET)
    expect(out.files.size).toBe(0)
  })
})
