'use strict';

const assert = require('assert');
const L = require('../ledger.js');

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
}

console.log('Running SoNoCaNhan ledger tests...');

test('parseVndAmount handles formatted numbers and Vietnamese shortcuts', () => {
    assert.strictEqual(L.parseVndAmount('50.000'), 50000);
    assert.strictEqual(L.parseVndAmount('50,000'), 50000);
    assert.strictEqual(L.parseVndAmount('50000 ₫'), 50000);
    assert.strictEqual(L.parseVndAmount('50k'), 50000);
    assert.strictEqual(L.parseVndAmount('1.5tr'), 1500000);
    assert.strictEqual(L.parseVndAmount('1,5 triệu'), 1500000);
    assert.strictEqual(L.parseVndAmount('2m'), 2000000);
    assert.strictEqual(L.parseVndAmount(250000), 250000);
    assert.ok(Number.isNaN(L.parseVndAmount('abc')));
    assert.ok(Number.isNaN(L.parseVndAmount('')));
    assert.ok(Number.isNaN(L.parseVndAmount(-500)));
});

test('two-way summary and partial payment calculation', () => {
    const ref = '2026-06-10';
    const r1 = L.createEntry({ direction: 'receivable', person: 'Minh', amount: '1tr', date: '2026-06-01', dueDate: '2026-06-05' });
    const r1Partial = L.recordPayment(r1, { amount: '400k', date: '2026-06-04', note: 'Đợt 1' });
    const p1 = L.createEntry({ direction: 'payable', person: 'Mẹ', amount: '500k', date: '2026-06-02', dueDate: '2026-06-20' });
    const r2Settled = L.settleEntry(L.createEntry({ direction: 'receivable', person: 'An', amount: '200k', date: '2026-05-01' }));

    assert.strictEqual(L.getRemainingAmount(r1Partial), 600000);
    assert.strictEqual(L.isSettled(r1Partial), false);
    assert.strictEqual(L.isSettled(r2Settled), true);

    const summary = L.calculateSummary([r1Partial, p1, r2Settled], ref);
    assert.strictEqual(summary.totalReceivable, 600000);
    assert.strictEqual(summary.totalPayable, 500000);
    assert.strictEqual(summary.netBalance, 100000);
    assert.strictEqual(summary.openReceivableCount, 1);
    assert.strictEqual(summary.openPayableCount, 1);
    assert.strictEqual(summary.settledCount, 1);
    assert.strictEqual(summary.overdueCount, 1);
    assert.strictEqual(summary.overdueAmount, 600000);
});

test('recordPayment rejects overpayment and zero', () => {
    const e = L.createEntry({ direction: 'payable', person: 'Nam', amount: 100000 });
    assert.throws(() => L.recordPayment(e, { amount: 150000 }), /vượt quá/);
    assert.throws(() => L.recordPayment(e, { amount: 0 }), /lớn hơn 0/);
});

test('groupByCounterparty nets receivable and payable for same person (case/space insensitive)', () => {
    const entries = [
        L.createEntry({ direction: 'receivable', person: 'Minh  Tuấn', amount: 500000 }),
        L.createEntry({ direction: 'payable', person: 'minh tuấn', amount: 150000 }),
        L.createEntry({ direction: 'payable', person: 'Mẹ', amount: 2000000 })
    ];
    const groups = L.groupByCounterparty(entries, '2026-06-10');
    assert.strictEqual(groups.length, 2);
    // Mẹ has larger abs net (2,000,000) than Minh Tuấn (350,000)
    assert.strictEqual(groups[0].name, 'Mẹ');
    assert.strictEqual(groups[0].net, -2000000);

    assert.strictEqual(groups[1].receivable, 500000);
    assert.strictEqual(groups[1].payable, 150000);
    assert.strictEqual(groups[1].net, 350000);
    assert.strictEqual(groups[1].openCount, 2);
});

test('getDueStatus accurately identifies overdue, today, soon, upcoming', () => {
    const ref = '2026-06-10';
    assert.deepStrictEqual(L.getDueStatus({ amount: 100, payments: [], dueDate: '2026-06-08' }, ref), { state: 'overdue', days: 2 });
    assert.deepStrictEqual(L.getDueStatus({ amount: 100, payments: [], dueDate: '2026-06-10' }, ref), { state: 'today', days: 0 });
    assert.deepStrictEqual(L.getDueStatus({ amount: 100, payments: [], dueDate: '2026-06-12' }, ref), { state: 'soon', days: 2 });
    assert.deepStrictEqual(L.getDueStatus({ amount: 100, payments: [], dueDate: '2026-06-25' }, ref), { state: 'upcoming', days: 15 });
});

test('validateImportPayload supports both v2 and legacy v1 format', () => {
    const legacy = [{ creditor: 'Mẹ', amount: '50000', date: '2026-05-01' }];
    const importedLegacy = L.validateImportPayload(legacy);
    assert.strictEqual(importedLegacy.length, 1);
    assert.strictEqual(importedLegacy[0].person, 'Mẹ');
    assert.strictEqual(importedLegacy[0].direction, 'payable');
    assert.strictEqual(importedLegacy[0].amount, 50000);

    const v2 = { version: 2, entries: [L.createEntry({ direction: 'receivable', person: 'Huy', amount: 300000 })] };
    const importedV2 = L.validateImportPayload(v2);
    assert.strictEqual(importedV2.length, 1);
    assert.strictEqual(importedV2[0].direction, 'receivable');

    assert.throws(() => L.validateImportPayload({ invalid: true }), /không đúng định dạng/);
});

console.log(`\nAll ${passed} tests passed.`);
