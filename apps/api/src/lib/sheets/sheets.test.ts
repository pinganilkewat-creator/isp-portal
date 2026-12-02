import { describe, expect, it } from 'vitest';
import { detectColumns } from '@isp/shared';
import { looksLikeMikrotik, parseCsv, parseMikrotikSecrets, toCsv, toMikrotikScript } from './text-formats';
import { colName, excelDate, readXlsx, writeXlsx } from './xlsx';
import { crc32, readZip, writeZip, ZipError } from './zip';

describe('zip', () => {
  it('crc32 matches the standard check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
  it('round-trips entries, including UTF-8 names', () => {
    const z = writeZip([{ name: 'a.txt', data: 'hello' }, { name: 'dir/नेपाल.xml', data: '<x/>'.repeat(1000) }]);
    const files = readZip(z);
    expect(files.get('a.txt')?.toString()).toBe('hello');
    expect(files.get('dir/नेपाल.xml')?.length).toBe(4000);
  });
  it('rejects things that are not zips', () => {
    expect(() => readZip(Buffer.from('name,password\nx,y\n'))).toThrow(ZipError);
  });
  it('refuses a zip that unpacks to too much', () => {
    const big = writeZip([{ name: 'big.xml', data: Buffer.alloc(5_000_000) }]);
    expect(() => readZip(big, { maxEntries: 10, maxTotalBytes: 1_000_000 })).toThrow(/too large/);
  });
});

describe('xlsx', () => {
  it('names columns like Excel', () => {
    expect([0, 25, 26, 27, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  });
  it('writes a workbook it can read back (text, numbers, unicode, special characters)', () => {
    const rows = [
      ['Full name', 'Mobile', 'Amount'],
      ['राम थापा', '0981234567', 1500],
      ['A & B <ltd> "x"', '9841000000', 0.5],
    ];
    const buf = writeXlsx([{ name: 'Customers', rows, header: true, textColumns: [1] }, { name: 'Packages', rows: [['P1']] }]);
    const sheet = readXlsx(buf, ['customers']);
    expect(sheet.name).toBe('Customers');
    expect(sheet.rows).toEqual([
      ['Full name', 'Mobile', 'Amount'],
      ['राम थापा', '0981234567', '1500'],
      ['A & B <ltd> "x"', '9841000000', '0.5'],
    ]);
    expect(readXlsx(buf, ['packages']).rows).toEqual([['P1']]);
  });
  it('reads shared strings, rich text, gaps, booleans and date-formatted cells like Excel writes them', () => {
    const files = [
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: 'xl/workbook.xml', data: '<workbook xmlns:r="r"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="/xl/worksheets/s.xml"/></Relationships>' },
      { name: 'xl/sharedStrings.xml', data: '<sst><si><t>Name</t></si><si><r><t>Expi</t></r><r><t xml:space="preserve">ry </t></r></si><si><t>Hari &amp; Sita</t></si></sst>' },
      { name: 'xl/styles.xml', data: '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/></cellXfs></styleSheet>' },
      {
        name: 'xl/worksheets/s.xml',
        data: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" t="b"><v>1</v></c><c r="C3" s="1"><v>46387</v></c><c r="D3" s="2"><v>46388</v></c><c r="E3"><v>9.841E+9</v></c></row></sheetData></worksheet>',
      },
    ];
    const sheet = readXlsx(writeZip(files));
    expect(sheet.rows[0]).toEqual(['Name', '', 'Expiry']);
    expect(sheet.rows[1]).toEqual([]);
    expect(sheet.rows[2]).toEqual(['Hari & Sita', 'TRUE', '2026-12-31', '2027-01-01', '9841000000']);
  });
  it('explains old .xls files', () => {
    expect(() => readXlsx(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]))).toThrow(/Save as/);
  });
  it('converts Excel serial dates', () => {
    expect(excelDate(45658)).toBe('2025-01-01');
    expect(excelDate(44196, true)).toBe('2025-01-01');
  });
});

describe('csv', () => {
  it('parses quotes, embedded commas and new lines, CRLF and BOM', () => {
    expect(parseCsv('﻿Name,Note\r\n"Thapa, Ram","said ""hi""\nthen left"\r\nSita,\r\n')).toEqual([
      ['Name', 'Note'],
      ['Thapa, Ram', 'said "hi"\nthen left'],
      ['Sita', ''],
    ]);
  });
  it('detects ; and tab separators', () => {
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('protects formula-like cells and undoes it when read back', () => {
    const csv = toCsv([['Password', 'Mobile'], ['=cmd|calc', '+9779841000000'], ['-x9', '9841']]);
    expect(csv).toContain("'=cmd|calc");
    expect(csv).toContain('+9779841000000');
    expect(parseCsv(csv)).toEqual([['Password', 'Mobile'], ['=cmd|calc', '+9779841000000'], ['-x9', '9841']]);
  });
});

describe('MikroTik secrets', () => {
  const exported = `# nov/30/2026 by RouterOS 7.16
/ppp profile
add name=50M rate-limit=50M/50M
/ppp secret
add caller-id=AA:BB:CC:00:11:22 comment="Ram Thapa, Kalanki" name=ram.thapa password=Ram@2083 profile=50M \\
    remote-address=10.10.0.5 service=pppoe
add disabled=yes name=old.user password="pa ss\\"q" profile=default service=pppoe
add comment="\\E0\\A4\\B0\\E0\\A4\\BE\\E0\\A4\\AE" name=nep password=xyz123 profile=20M
/ip pool
add name=x ranges=10.0.0.1-10.0.0.9
`;
  it('recognises an export', () => {
    expect(looksLikeMikrotik(exported)).toBe(true);
    expect(looksLikeMikrotik('Full name,PPPoE username\n')).toBe(false);
  });
  it('reads only PPP secrets, with continuation lines, quotes, escapes and disabled', () => {
    expect(parseMikrotikSecrets(exported)).toEqual([
      ['Name', 'Password', 'Profile', 'Comment', 'Remote address', 'Caller ID', 'Status'],
      ['ram.thapa', 'Ram@2083', '50M', 'Ram Thapa, Kalanki', '10.10.0.5', 'AA:BB:CC:00:11:22', 'Active'],
      ['old.user', 'pa ss"q', 'default', '', '', '', 'Suspended'],
      ['nep', 'xyz123', '20M', 'राम', '', '', 'Active'],
    ]);
  });
  it('writes a script that reads back the same', () => {
    const script = toMikrotikScript([{ name: 'a.b', password: 'p"$x?', profile: '50M', comment: 'Hari', remoteAddress: '10.0.0.2', callerId: null, disabled: true }]);
    expect(parseMikrotikSecrets(script)[1]).toEqual(['a.b', 'p"$x?', '50M', 'Hari', '10.0.0.2', '', 'Suspended']);
  });
});

describe('column detection', () => {
  it('maps our own template headings', () => {
    const d = detectColumns(['Full name', 'PPPoE username', 'PPPoE password', 'Package', 'Mobile', 'Expiry date']);
    expect(d.source).toBe('generic');
    expect(d.map).toMatchObject({ fullName: 0, pppoeUsername: 1, pppoePassword: 2, package: 3, phone: 4, expiresAt: 5 });
  });
  it('maps other portals\' headings', () => {
    const d = detectColumns(['ID', 'Customer', 'Username', 'Password', 'Plan', 'Phone Number', 'Next renewal', 'Branch', 'Something else']);
    expect(d.map).toMatchObject({ oldAccountId: 0, fullName: 1, pppoeUsername: 2, pppoePassword: 3, package: 4, phone: 5, expiresAt: 6, branch: 7 });
    expect(d.ignored).toEqual(['Something else']);
  });
  it('treats MikroTik Name as the login and Comment as the customer name', () => {
    const d = detectColumns(['Name', 'Password', 'Service', 'Caller ID', 'Profile', 'Remote Address', 'Comment']);
    expect(d.source).toBe('mikrotik');
    expect(d.map).toMatchObject({ pppoeUsername: 0, pppoePassword: 1, macAddress: 3, package: 4, staticIp: 5, fullName: 6 });
  });
});
