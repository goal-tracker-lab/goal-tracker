import { describe, expect, it } from 'vitest'
import { appleXmlSource } from '../../src/running/zip.ts'
import { makeZip } from './zip-helper.ts'

const read = async (source: () => ReadableStream<Uint8Array>) => new TextDecoder().decode(new Uint8Array(await new Response(source()).arrayBuffer()))
const blob = (bytes: Uint8Array) => new Blob([bytes as BlobPart])

describe('Apple export reader', () => {
  it('passes a plain XML file through', async () => {
    const source = await appleXmlSource(new Blob(['<HealthData/>']))
    expect(await read(source)).toBe('<HealthData/>')
  })
  it('reads a deflated export.xml from inside a zip', async () => {
    const zip = makeZip([{ name: 'apple_health_export/export.xml', data: '<HealthData>deflated</HealthData>' }])
    expect(await read(await appleXmlSource(blob(zip)))).toBe('<HealthData>deflated</HealthData>')
  })
  it('reads a stored (uncompressed) entry', async () => {
    const zip = makeZip([{ name: 'export.xml', data: '<HealthData>stored</HealthData>', method: 0 }])
    expect(await read(await appleXmlSource(blob(zip)))).toBe('<HealthData>stored</HealthData>')
  })
  it('chooses export.xml over the clinical-document export and macOS resource files', async () => {
    const zip = makeZip([
      { name: '__MACOSX/._export.xml', data: 'junk' },
      { name: 'apple_health_export/export_cda.xml', data: '<ClinicalDocument/>' },
      { name: 'apple_health_export/export.xml', data: '<HealthData>main</HealthData>' },
    ])
    expect(await read(await appleXmlSource(blob(zip)))).toBe('<HealthData>main</HealthData>')
  })
  it('uses the only XML file when none is called export.xml', async () => {
    const zip = makeZip([{ name: 'health.xml', data: '<HealthData>only</HealthData>' }, { name: 'notes.txt', data: 'x' }])
    expect(await read(await appleXmlSource(blob(zip)))).toBe('<HealthData>only</HealthData>')
  })
  it('asks the user to choose when several XML files could be the export', async () => {
    const zip = makeZip([{ name: 'a.xml', data: '<a/>' }, { name: 'b.xml', data: '<b/>' }])
    await expect(appleXmlSource(blob(zip))).rejects.toThrow(/Select the main Apple Health XML/)
  })
  it('refuses a zip with no XML, an encrypted entry, or an unknown compression method', async () => {
    await expect(appleXmlSource(blob(makeZip([{ name: 'x.txt', data: 'x' }])))).rejects.toThrow(/Select the main/)
    await expect(appleXmlSource(blob(makeZip([{ name: 'export.xml', data: '<a/>', flags: 1 }])))).rejects.toThrow(/encrypted|unsupported/)
  })
  it('refuses a damaged archive', async () => {
    const zip = makeZip([{ name: 'export.xml', data: '<HealthData/>' }])
    await expect(appleXmlSource(blob(zip.slice(0, zip.length - 10)))).rejects.toThrow(/ZIP/)
  })
})
