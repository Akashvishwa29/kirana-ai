import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dbManager } from '../database/db.js';
import { seedDemoDatabase } from '../database/seed.js';
import {
  convertToBaseUnits,
  normalizeUnicodeAndDigits,
  parseNaturalQuantity,
  resolveProductName,
} from '../normalization/normalizer.js';
import { parseCommandLocally } from '../normalization/localParser.js';

describe('Multilingual Normalization & Local Parser', () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kirana-norm-'));
    dbManager.resetConnectionsForTest(
      path.join(tmpDir, 'demo.db'),
      path.join(tmpDir, 'live.db')
    );
    const demoDb = dbManager.getDemoDbOnly();
    seedDemoDatabase(demoDb);
  });

  after(() => {
    dbManager.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('converts Devanagari numerals to ASCII digits', () => {
    assert.equal(normalizeUnicodeAndDigits('१२.५ किलो आटा'), '12.5 किलो आटा');
    assert.equal(parseNaturalQuantity('५'), 5);
  });

  it('parses Hindi natural fractional quantities', () => {
    assert.equal(parseNaturalQuantity('एक'), 1);
    assert.equal(parseNaturalQuantity('आधा'), 0.5);
    assert.equal(parseNaturalQuantity('पाव'), 0.25);
    assert.equal(parseNaturalQuantity('डेढ़'), 1.5);
    assert.equal(parseNaturalQuantity('ढाई'), 2.5);
    assert.equal(parseNaturalQuantity('सवा'), 1.25);
    assert.equal(parseNaturalQuantity('पौने दो'), 1.75);
  });

  it('converts compatible units to safe integer base units and rejects invalid precision or containers', () => {
    const kg = convertToBaseUnits(1.5, 'किलो', 'g');
    assert.equal(kg.ok, true);
    if (kg.ok) assert.equal(kg.baseQty, 1500);

    const quintal = convertToBaseUnits(1, 'क्विंटल', 'g');
    assert.equal(quintal.ok, true);
    if (quintal.ok) assert.equal(quintal.baseQty, 100000);

    const dozen = convertToBaseUnits(2, 'दर्जन', 'pcs');
    assert.equal(dozen.ok, true);
    if (dozen.ok) assert.equal(dozen.baseQty, 24);

    const ml = convertToBaseUnits(500, 'मिलीलीटर', 'ml');
    assert.equal(ml.ok, true);
    if (ml.ok) assert.equal(ml.baseQty, 500);

    const badFracPcs = convertToBaseUnits(0.5, 'pcs', 'pcs');
    assert.equal(badFracPcs.ok, false);

    const mismatch = convertToBaseUnits(2, 'kg', 'ml');
    assert.equal(mismatch.ok, false);

    const packet = convertToBaseUnits(3, 'packet', 'g');
    assert.equal(packet.ok, false);
  });

  it('resolves product aliases and flags ambiguous generic products', () => {
    const db = dbManager.getDb('DEMO');
    const atta = resolveProductName(db, 1, 'गेहूं का आटा');
    assert.equal(atta.status, 'MATCHED');
    assert.equal(atta.product?.name, 'Wheat Flour');

    const dal = resolveProductName(db, 1, 'दाल');
    assert.equal(dal.status, 'AMBIGUOUS');
    assert.ok(dal.candidates.length >= 2);

    const unknown = resolveProductName(db, 1, 'Dragonfruit Jam');
    assert.equal(unknown.status, 'UNKNOWN');
  });

  it('parses multi-item Hindi purchase command accurately', () => {
    const db = dbManager.getDb('DEMO');
    const res = parseCommandLocally(
      db,
      1,
      'आज पांच किलो आटा, दस किलो चावल और तीन किलो अरहर दाल आई है।',
      'AUTO'
    );
    assert.equal(res.intent, 'PURCHASE');
    assert.equal(res.needs_review, false);
    assert.equal(res.items.length, 3);
    assert.equal(res.items[0].normalized_name, 'Wheat Flour');
    assert.equal(res.items[0].base_qty, 5000);
    assert.equal(res.items[1].normalized_name, 'Rice');
    assert.equal(res.items[1].base_qty, 10000);
    assert.equal(res.items[2].normalized_name, 'Toor Dal');
    assert.equal(res.items[2].base_qty, 3000);
  });

  it('never guesses intent in AUTO mode and detects mode contradictions', () => {
    const db = dbManager.getDb('DEMO');
    const autoAmbig = parseCommandLocally(db, 1, 'आटा 1 किलो, चावल 2 किलो', 'AUTO');
    assert.equal(autoAmbig.intent, 'UNKNOWN');
    assert.equal(autoAmbig.needs_review, true);

    const addMode = parseCommandLocally(db, 1, 'आटा 1 किलो, चावल 2 किलो', 'ADD_STOCK');
    assert.equal(addMode.intent, 'PURCHASE');
    assert.equal(addMode.needs_review, false);

    const contradiction = parseCommandLocally(db, 1, 'आज 5 किलो चीनी बिक गई', 'ADD_STOCK');
    assert.equal(contradiction.intent, 'UNKNOWN');
    assert.equal(contradiction.needs_review, true);
    assert.ok(contradiction.clarification);
  });

  it('detects stock, sales, and forecast queries without mutating', () => {
    const db = dbManager.getDb('DEMO');
    const q1 = parseCommandLocally(db, 1, 'मेरे पास कितना आटा बचा है?', 'AUTO');
    assert.equal(q1.intent, 'STOCK_QUERY');
    assert.equal(q1.items[0]?.normalized_name, 'Wheat Flour');

    const q2 = parseCommandLocally(db, 1, 'आज कितनी चीनी बिकी?', 'AUTO');
    assert.equal(q2.intent, 'SALES_QUERY');
    assert.equal(q2.items[0]?.normalized_name, 'Sugar');

    const q3 = parseCommandLocally(db, 1, 'Which products are running out?', 'AUTO');
    assert.equal(q3.intent, 'FORECAST_QUERY');
  });
});
