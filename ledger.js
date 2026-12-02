/**
 * Sổ Nợ Cá Nhân — Pure Domain Logic (UMD-compatible: works in browser & Node tests)
 * Handles two-way debts ('receivable' = người khác nợ tôi, 'payable' = tôi nợ người khác),
 * forgiving Vietnamese currency parsing, partial payments, counterparty netting, and validation.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.SoNoLedger = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const STORAGE_KEY = 'sonocanhan_v2';
    const LEGACY_STORAGE_KEY = 'debts';
    const SCHEMA_VERSION = 2;

    /**
     * Forgiving Vietnamese currency parser.
     * Supports: "50.000", "50,000", "50000", "50k", "1.5tr", "1,5tr", "2m", "500 k", "2 triệu"
     * Returns integer VND (>= 0) or NaN if invalid.
     */
    function parseVndAmount(raw) {
        if (typeof raw === 'number') {
            return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : NaN;
        }
        if (typeof raw !== 'string') return NaN;

        const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '');
        if (!cleaned) return NaN;

        // Suffix shortcuts: k / nghìn / ngàn (x1,000), tr / triệu / m (x1,000,000), tỷ (x1,000,000,000)
        const suffixMatch = cleaned.match(/^(\d+(?:[.,]\d+)?)(k|nghin|ngan|nghìn|ngàn|tr|trieu|triệu|m|ty|tỷ)$/);
        if (suffixMatch) {
            const num = parseFloat(suffixMatch[1].replace(',', '.'));
            if (!Number.isFinite(num) || num < 0) return NaN;
            const unit = suffixMatch[2];
            if (unit === 'k' || unit.startsWith('ng')) return Math.round(num * 1000);
            if (unit === 'tr' || unit.startsWith('tri') || unit === 'm') return Math.round(num * 1_000_000);
            if (unit === 'ty' || unit === 'tỷ') return Math.round(num * 1_000_000_000);
        }

        // Plain formatted number: strip dots, commas, currency symbols (₫, đ, vnd)
        const stripped = cleaned.replace(/(₫|đ|vnd)$/i, '').replace(/[.,_]/g, '');
        if (!/^\d+$/.test(stripped)) return NaN;
        const val = parseInt(stripped, 10);
        return Number.isSafeInteger(val) && val >= 0 ? val : NaN;
    }

    function formatVnd(amount, options) {
        const opts = options || {};
        const num = Math.round(Number(amount) || 0);
        if (opts.compact) {
            const abs = Math.abs(num);
            const sign = num < 0 ? '-' : (opts.signed && num > 0 ? '+' : '');
            if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(abs % 1_000_000_000 === 0 ? 0 : 1)} tỷ`;
            if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(abs % 1_000_000 === 0 ? 0 : 1)} tr`;
            if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(0)}k`;
            return `${sign}${abs} ₫`;
        }
        const formatted = Math.abs(num).toLocaleString('vi-VN');
        const prefix = num < 0 ? '-' : (opts.signed && num > 0 ? '+' : '');
        return opts.noSymbol ? `${prefix}${formatted}` : `${prefix}${formatted} ₫`;
    }

    function normalizePersonKey(name) {
        return String(name || '')
            .trim()
            .replace(/\s+/g, ' ')
            .toLowerCase();
    }

    function generateId() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return 'sn_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }

    function todayISO(now) {
        const d = now instanceof Date ? now : new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function getPaidAmount(entry) {
        if (!entry || !Array.isArray(entry.payments)) return 0;
        return entry.payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    }

    function getRemainingAmount(entry) {
        const principal = Math.max(0, Math.round(Number(entry.amount) || 0));
        const paid = getPaidAmount(entry);
        return Math.max(0, principal - paid);
    }

    function isSettled(entry) {
        return getRemainingAmount(entry) === 0;
    }

    /**
     * Returns due status relative to reference date (YYYY-MM-DD):
     * { state: 'none' | 'settled' | 'overdue' | 'today' | 'soon' | 'upcoming', days: number | null }
     */
    function getDueStatus(entry, refDateISO) {
        if (isSettled(entry)) return { state: 'settled', days: null };
        if (!entry.dueDate) return { state: 'none', days: null };

        const ref = refDateISO || todayISO();
        const dueMs = Date.parse(entry.dueDate + 'T00:00:00Z');
        const refMs = Date.parse(ref + 'T00:00:00Z');
        if (Number.isNaN(dueMs) || Number.isNaN(refMs)) return { state: 'none', days: null };

        const diffDays = Math.round((dueMs - refMs) / 86_400_000);
        if (diffDays < 0) return { state: 'overdue', days: Math.abs(diffDays) };
        if (diffDays === 0) return { state: 'today', days: 0 };
        if (diffDays <= 3) return { state: 'soon', days: diffDays };
        return { state: 'upcoming', days: diffDays };
    }

    function createEntry(input) {
        const direction = input.direction === 'receivable' ? 'receivable' : 'payable';
        const person = String(input.person || '').trim().replace(/\s+/g, ' ');
        const amount = parseVndAmount(input.amount);

        if (!person) throw new Error('Vui lòng nhập tên người liên quan.');
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error('Số tiền phải lớn hơn 0.');
        }

        const date = input.date || todayISO();
        const dueDate = input.dueDate || '';
        const note = String(input.note || '').trim();
        const category = String(input.category || 'Khác').trim();

        return {
            id: input.id || generateId(),
            direction,
            person,
            amount,
            date,
            dueDate,
            category,
            note,
            payments: Array.isArray(input.payments) ? input.payments : [],
            createdAt: input.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
    }

    function recordPayment(entry, paymentInput) {
        const remaining = getRemainingAmount(entry);
        if (remaining <= 0) {
            throw new Error('Khoản này đã được tất toán.');
        }
        const amount = parseVndAmount(paymentInput.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error('Số tiền thanh toán phải lớn hơn 0.');
        }
        if (amount > remaining) {
            throw new Error(`Số tiền thanh toán vượt quá phần còn lại (${formatVnd(remaining)}).`);
        }

        const payment = {
            id: generateId(),
            amount,
            date: paymentInput.date || todayISO(),
            note: String(paymentInput.note || '').trim(),
            createdAt: new Date().toISOString()
        };

        return {
            ...entry,
            payments: [...(entry.payments || []), payment],
            updatedAt: new Date().toISOString()
        };
    }

    function settleEntry(entry, note, date) {
        const remaining = getRemainingAmount(entry);
        if (remaining <= 0) return entry;
        return recordPayment(entry, {
            amount: remaining,
            date: date || todayISO(),
            note: note || 'Tất toán toàn bộ'
        });
    }

    function calculateSummary(entries, refDateISO) {
        let totalReceivable = 0;
        let totalPayable = 0;
        let openReceivableCount = 0;
        let openPayableCount = 0;
        let settledCount = 0;
        let overdueCount = 0;
        let overdueAmount = 0;

        for (const entry of entries) {
            const remaining = getRemainingAmount(entry);
            if (remaining === 0) {
                settledCount += 1;
                continue;
            }
            if (entry.direction === 'receivable') {
                totalReceivable += remaining;
                openReceivableCount += 1;
            } else {
                totalPayable += remaining;
                openPayableCount += 1;
            }
            const due = getDueStatus(entry, refDateISO);
            if (due.state === 'overdue') {
                overdueCount += 1;
                overdueAmount += remaining;
            }
        }

        return {
            totalReceivable,
            totalPayable,
            netBalance: totalReceivable - totalPayable,
            openReceivableCount,
            openPayableCount,
            openCount: openReceivableCount + openPayableCount,
            settledCount,
            overdueCount,
            overdueAmount
        };
    }

    /**
     * Groups open & settled entries by normalized person name and calculates
     * two-way net balance per person (receivable - payable).
     */
    function groupByCounterparty(entries, refDateISO) {
        const map = new Map();

        for (const entry of entries) {
            const key = normalizePersonKey(entry.person);
            if (!key) continue;

            if (!map.has(key)) {
                map.set(key, {
                    key,
                    name: entry.person,
                    receivable: 0,
                    payable: 0,
                    net: 0,
                    openCount: 0,
                    settledCount: 0,
                    overdueCount: 0,
                    entries: []
                });
            }

            const group = map.get(key);
            const remaining = getRemainingAmount(entry);
            group.entries.push(entry);

            if (remaining === 0) {
                group.settledCount += 1;
            } else {
                group.openCount += 1;
                if (entry.direction === 'receivable') {
                    group.receivable += remaining;
                } else {
                    group.payable += remaining;
                }
                if (getDueStatus(entry, refDateISO).state === 'overdue') {
                    group.overdueCount += 1;
                }
            }
            group.net = group.receivable - group.payable;
        }

        return Array.from(map.values()).sort((a, b) => {
            // Active counterparties first, sorted by largest absolute net impact
            if ((a.openCount > 0) !== (b.openCount > 0)) return a.openCount > 0 ? -1 : 1;
            return Math.abs(b.net) - Math.abs(a.net) || (b.receivable + b.payable) - (a.receivable + a.payable);
        });
    }

    function filterAndSortEntries(entries, options, refDateISO) {
        const opts = options || {};
        const query = (opts.query || '').trim().toLowerCase();
        const filter = opts.filter || 'open';
        const sort = opts.sort || 'newest';

        const filtered = entries.filter((entry) => {
            const settled = isSettled(entry);
            const due = getDueStatus(entry, refDateISO);

            if (filter === 'open' && settled) return false;
            if (filter === 'receivable' && (entry.direction !== 'receivable' || settled)) return false;
            if (filter === 'payable' && (entry.direction !== 'payable' || settled)) return false;
            if (filter === 'overdue' && due.state !== 'overdue') return false;
            if (filter === 'settled' && !settled) return false;

            if (query) {
                const haystack = `${entry.person} ${entry.note || ''} ${entry.category || ''}`.toLowerCase();
                if (!haystack.includes(query)) return false;
            }
            return true;
        });

        return filtered.sort((a, b) => {
            if (sort === 'amount_desc') {
                return getRemainingAmount(b) - getRemainingAmount(a) || b.amount - a.amount;
            }
            if (sort === 'amount_asc') {
                return getRemainingAmount(a) - getRemainingAmount(b) || a.amount - b.amount;
            }
            if (sort === 'due_soon') {
                const aDue = a.dueDate || '9999-12-31';
                const bDue = b.dueDate || '9999-12-31';
                return aDue.localeCompare(bDue);
            }
            // default: newest
            return (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || '');
        });
    }

    function buildReminderMessage(entry) {
        const remaining = formatVnd(getRemainingAmount(entry));
        const reasonPart = entry.note ? ` (${entry.note})` : '';
        const duePart = entry.dueDate ? `, hẹn ngày ${entry.dueDate.split('-').reverse().join('/')}` : '';

        if (entry.direction === 'receivable') {
            return `Chào ${entry.person}, mình nhắn nhẹ về khoản ${remaining}${reasonPart}${duePart}. Khi nào tiện bạn chuyển giúp mình nha, cảm ơn bạn nhiều!`;
        }
        return `Chào ${entry.person}, mình xác nhận còn nợ bạn ${remaining}${reasonPart}${duePart}. Mình sẽ sớm gửi lại bạn nhé!`;
    }

    function validateImportPayload(rawData) {
        let list = null;
        if (Array.isArray(rawData)) {
            list = rawData;
        } else if (rawData && typeof rawData === 'object' && Array.isArray(rawData.entries)) {
            list = rawData.entries;
        }
        if (!list) {
            throw new Error('File không đúng định dạng Sổ Nợ Cá Nhân.');
        }

        const sanitized = [];
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            // Support importing both v2 format and legacy v1 ({ creditor, amount, date })
            const isLegacy = !item.person && item.creditor;
            const person = isLegacy ? item.creditor : item.person;
            const direction = item.direction === 'receivable' ? 'receivable' : 'payable';
            const amount = parseVndAmount(item.amount);
            if (!person || !Number.isFinite(amount) || amount <= 0) continue;

            const validPayments = Array.isArray(item.payments)
                ? item.payments
                    .filter((p) => p && Number.isFinite(parseVndAmount(p.amount)) && parseVndAmount(p.amount) > 0)
                    .map((p) => ({
                        id: p.id || generateId(),
                        amount: parseVndAmount(p.amount),
                        date: p.date || todayISO(),
                        note: String(p.note || '').trim(),
                        createdAt: p.createdAt || new Date().toISOString()
                    }))
                : [];

            sanitized.push({
                id: item.id || generateId(),
                direction,
                person: String(person).trim().replace(/\s+/g, ' '),
                amount,
                date: item.date || todayISO(),
                dueDate: item.dueDate || '',
                category: String(item.category || 'Khác').trim(),
                note: String(item.note || '').trim(),
                payments: validPayments,
                createdAt: item.createdAt || new Date().toISOString(),
                updatedAt: item.updatedAt || new Date().toISOString()
            });
        }

        return sanitized;
    }

    function createSampleEntries(refDateISO) {
        const ref = refDateISO || todayISO();
        const shiftDays = (days) => {
            const d = new Date(ref + 'T00:00:00Z');
            d.setUTCDate(d.getUTCDate() + days);
            return d.toISOString().slice(0, 10);
        };

        return [
            createEntry({
                direction: 'receivable',
                person: 'Minh Tuấn',
                amount: 1_500_000,
                date: shiftDays(-12),
                dueDate: shiftDays(-2),
                category: 'Bạn bè',
                note: 'Ứng tiền đặt vé máy bay Đà Lạt',
                payments: [
                    { id: generateId(), amount: 500_000, date: shiftDays(-5), note: 'Chuyển trước đợt 1', createdAt: new Date().toISOString() }
                ]
            }),
            createEntry({
                direction: 'payable',
                person: 'Minh Tuấn',
                amount: 220_000,
                date: shiftDays(-3),
                dueDate: shiftDays(4),
                category: 'Ăn uống',
                note: 'Chia tiền lẩu tối thứ 6'
            }),
            createEntry({
                direction: 'receivable',
                person: 'Lan Anh',
                amount: 800_000,
                date: shiftDays(-4),
                dueDate: shiftDays(2),
                category: 'Công việc',
                note: 'Mua chung tài khoản Figma năm'
            }),
            createEntry({
                direction: 'payable',
                person: 'Mẹ',
                amount: 3_000_000,
                date: shiftDays(-20),
                dueDate: shiftDays(15),
                category: 'Gia đình',
                note: 'Mượn đóng tiền nhà tháng này',
                payments: [
                    { id: generateId(), amount: 1_000_000, date: shiftDays(-8), note: 'Gửi lại đợt 1', createdAt: new Date().toISOString() }
                ]
            }),
            createEntry({
                direction: 'receivable',
                person: 'Quốc Bảo',
                amount: 350_000,
                date: shiftDays(-18),
                dueDate: shiftDays(-10),
                category: 'Ăn uống',
                note: 'Tiền cà phê + gửi xe cuối tuần',
                payments: [
                    { id: generateId(), amount: 350_000, date: shiftDays(-9), note: 'Đã chuyển khoản', createdAt: new Date().toISOString() }
                ]
            })
        ];
    }

    return {
        STORAGE_KEY,
        LEGACY_STORAGE_KEY,
        SCHEMA_VERSION,
        parseVndAmount,
        formatVnd,
        normalizePersonKey,
        generateId,
        todayISO,
        getPaidAmount,
        getRemainingAmount,
        isSettled,
        getDueStatus,
        createEntry,
        recordPayment,
        settleEntry,
        calculateSummary,
        groupByCounterparty,
        filterAndSortEntries,
        buildReminderMessage,
        validateImportPayload,
        createSampleEntries
    };
});
