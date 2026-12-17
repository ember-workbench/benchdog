import { describe, expect, it } from 'vitest'

import { INGEST_NULL, OptionError, parseCsv, parseCsvRecords, writeCsv } from '../src/index.js'

describe('csv', () => {
  const awkward = [
    'plain',
    'a,b',
    'say "hi"',
    'line one\nline two',
    'crlf\r\nline',
    ' space at the ends ',
    'emoji \u{1F600} and é',
    "it's",
    '"',
    ',',
  ]

  it('round trips awkward values', () => {
    const header = ['Id', 'Value']
    const rows = awkward.map((value, index) => [String(index), value])
    const text = writeCsv(header, rows, { nullMarker: '' })
    expect(parseCsv(text)).toEqual([header, ...rows])
  })

  it('writes LF line ends and quotes only the values that need quotes', () => {
    const text = writeCsv(
      ['a', 'b'],
      [
        ['1', 'x,y'],
        ['2', 'z'],
      ],
      { nullMarker: '' },
    )
    expect(text).toBe('a,b\n1,"x,y"\n2,z\n')
  })

  it('writes null as the marker of the caller, and an empty text as an empty field', () => {
    const rows = [[null, '']]
    expect(writeCsv(['a', 'b'], rows, { nullMarker: INGEST_NULL })).toBe('a,b\n#N/A,\n')
    expect(writeCsv(['a', 'b'], rows, { nullMarker: '' })).toBe('a,b\n,\n')
  })

  it('needs the null marker', () => {
    expect(() => writeCsv(['a'], [['1']], {} as never)).toThrow(OptionError)
  })

  it('refuses a row with the wrong number of values', () => {
    expect(() => writeCsv(['a', 'b'], [['1']], { nullMarker: '' })).toThrow(OptionError)
  })

  it('reads CRLF, a BOM, quoted quotes and a last line with no line end', () => {
    const text = '﻿"sf__Id","Name"\r\n"001","A ""quoted"" name"\r\n002,last'
    expect(parseCsv(text)).toEqual([
      ['sf__Id', 'Name'],
      ['001', 'A "quoted" name'],
      ['002', 'last'],
    ])
  })

  it('keeps empty fields, and a quoted empty field at the end of the text', () => {
    expect(parseCsv('a,b,c\n,,\n1,,""')).toEqual([
      ['a', 'b', 'c'],
      ['', '', ''],
      ['1', '', ''],
    ])
  })

  it('ends a row at a CR with no LF', () => {
    expect(parseCsv('a,b\r1,2\r')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
  })

  it('refuses a quote with no end', () => {
    expect(() => parseCsv('a\n"open')).toThrow(OptionError)
  })

  it('gives records by header name', () => {
    expect(parseCsvRecords('sf__Id,sf__Error\n001,"BAD:x,y"\n')).toEqual([
      { sf__Id: '001', sf__Error: 'BAD:x,y' },
    ])
    expect(parseCsvRecords('')).toEqual([])
  })
})
