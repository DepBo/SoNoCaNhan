(function () {
    'use strict';

    const L = window.SoNoLedger;
    const THEME_KEY = 'sonocanhan_theme';

    // Application State
    const state = {
        entries: [],
        view: 'entries', // 'entries' | 'people'
        filter: 'open',  // 'open' | 'receivable' | 'payable' | 'overdue' | 'settled' | 'all'
        query: '',
        sort: 'newest',
        undoSnapshot: null,
        toastTimer: null
    };

    // Cached DOM elements
    const el = {};

    const ICONS = {
        check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
        wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/></svg>',
        copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
        edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
        trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
        book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>'
    };

    function escapeHTML(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatDateVN(iso) {
        if (!iso) return '';
        const parts = iso.split('-');
        return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : iso;
    }

    function getInitials(name) {
        const words = String(name || '').trim().split(/\s+/).filter(Boolean);
        if (words.length === 0) return '?';
        if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
        return (words[0][0] + words[words.length - 1][0]).toUpperCase();
    }

    // Storage
    function loadEntries() {
        try {
            const raw = localStorage.getItem(L.STORAGE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return L.validateImportPayload(parsed);
        } catch {
            return [];
        }
    }

    function saveEntries() {
        const payload = {
            version: L.SCHEMA_VERSION,
            updatedAt: new Date().toISOString(),
            entries: state.entries
        };
        localStorage.setItem(L.STORAGE_KEY, JSON.stringify(payload));
    }

    function checkLegacyData() {
        try {
            const raw = localStorage.getItem(L.LEGACY_STORAGE_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
                el.legacyBannerText.textContent = `Phát hiện ${parsed.length} khoản nợ từ phiên bản cũ trong trình duyệt.`;
                el.legacyBanner.hidden = false;
            }
        } catch {
            // ignore corrupted legacy data
        }
    }

    // Theme (default to warm Animal Island daylight unless user explicitly picks night mode)
    function initTheme() {
        const saved = localStorage.getItem(THEME_KEY);
        const preferred = saved === 'dark' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', preferred);
    }

    function toggleTheme() {
        const current = document.documentElement.getAttribute('data-theme');
        const next = current === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem(THEME_KEY, next);
    }

    // Toast with optional Undo
    function showToast(message, options) {
        const opts = options || {};
        clearTimeout(state.toastTimer);
        el.toastRegion.innerHTML = '';

        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.innerHTML = `<span>${escapeHTML(message)}</span>`;

        if (opts.undo) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'toast-undo';
            btn.textContent = 'Hoàn tác';
            btn.addEventListener('click', () => {
                if (state.undoSnapshot) {
                    state.entries = state.undoSnapshot;
                    state.undoSnapshot = null;
                    saveEntries();
                    render();
                    showToast('Đã hoàn tác thay đổi.');
                }
            });
            toast.appendChild(btn);
        }

        el.toastRegion.appendChild(toast);
        state.toastTimer = setTimeout(() => {
            el.toastRegion.innerHTML = '';
        }, opts.undo ? 5500 : 3000);
    }

    function commitChange(mutator, toastMessage, allowUndo) {
        if (allowUndo) {
            state.undoSnapshot = JSON.parse(JSON.stringify(state.entries));
        }
        mutator();
        saveEntries();
        render();
        if (toastMessage) showToast(toastMessage, { undo: Boolean(allowUndo) });
    }

    // Rendering
    function renderOverview() {
        const summary = L.calculateSummary(state.entries);

        el.netBalanceValue.textContent = L.formatVnd(summary.netBalance, { signed: true });
        el.netBalanceValue.classList.remove('is-positive', 'is-negative');
        el.netStatusPill.classList.remove('status-positive', 'status-negative', 'status-neutral');

        if (summary.netBalance > 0) {
            el.netBalanceValue.classList.add('is-positive');
            el.netStatusPill.classList.add('status-positive');
            el.netStatusPill.textContent = 'Bạn đang dương (Phải thu > Phải trả)';
        } else if (summary.netBalance < 0) {
            el.netBalanceValue.classList.add('is-negative');
            el.netStatusPill.classList.add('status-negative');
            el.netStatusPill.textContent = 'Bạn đang âm (Phải trả > Phải thu)';
        } else {
            el.netStatusPill.classList.add('status-neutral');
            el.netStatusPill.textContent = 'Cân bằng';
        }

        el.metaOpenCount.textContent = `${summary.openCount} khoản đang mở`;
        el.metaSettledCount.textContent = `${summary.settledCount} đã tất toán`;

        const totalVolume = summary.totalReceivable + summary.totalPayable;
        const recPct = totalVolume > 0 ? Math.round((summary.totalReceivable / totalVolume) * 100) : 50;
        const payPct = totalVolume > 0 ? 100 - recPct : 50;

        el.ratioReceivable.style.width = `${totalVolume > 0 ? recPct : 0}%`;
        el.ratioPayable.style.width = `${totalVolume > 0 ? payPct : 0}%`;
        el.ratioRecPct.textContent = totalVolume > 0 ? `${recPct}%` : '0%';
        el.ratioPayPct.textContent = totalVolume > 0 ? `${payPct}%` : '0%';

        el.kpiRecAmount.textContent = L.formatVnd(summary.totalReceivable);
        el.kpiRecCount.textContent = `${summary.openReceivableCount} khoản`;
        el.kpiPayAmount.textContent = L.formatVnd(summary.totalPayable);
        el.kpiPayCount.textContent = `${summary.openPayableCount} khoản`;

        // Sync selected outline on KPI cards
        document.querySelectorAll('[data-quick-filter]').forEach((btn) => {
            btn.classList.toggle('is-selected', state.view === 'entries' && state.filter === btn.dataset.quickFilter);
        });

        if (summary.overdueCount > 0) {
            el.overdueStripText.textContent = `Có ${summary.overdueCount} khoản quá hạn (${L.formatVnd(summary.overdueAmount)}).`;
            el.overdueStrip.hidden = false;
        } else {
            el.overdueStrip.hidden = true;
        }
    }

    function renderPeopleDatalist() {
        const names = Array.from(new Set(state.entries.map((e) => e.person).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'vi'));
        el.peopleDatalist.innerHTML = names.map((n) => `<option value="${escapeHTML(n)}"></option>`).join('');
    }

    function buildDueTag(entry) {
        const due = L.getDueStatus(entry);
        if (due.state === 'settled') return '<span class="tag tag-settled">Đã tất toán</span>';
        if (due.state === 'overdue') return `<span class="tag tag-overdue">Quá hạn ${due.days} ngày</span>`;
        if (due.state === 'today') return '<span class="tag tag-soon">Hạn hôm nay</span>';
        if (due.state === 'soon') return `<span class="tag tag-soon">Còn ${due.days} ngày</span>`;
        return '';
    }

    function renderEntriesView() {
        const items = L.filterAndSortEntries(state.entries, {
            filter: state.filter,
            query: state.query,
            sort: state.sort
        });

        if (items.length === 0) {
            const isCompletelyEmpty = state.entries.length === 0;
            el.ledgerContainer.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">${ICONS.book}</div>
                    <h3>${isCompletelyEmpty ? 'Sổ nợ của bạn đang trống' : 'Không tìm thấy khoản nào phù hợp'}</h3>
                    <p>${isCompletelyEmpty
                        ? 'Bắt đầu ghi lại khoản người khác nợ bạn hoặc bạn nợ người khác. Dữ liệu được lưu hoàn toàn trên máy.'
                        : 'Thử đổi bộ lọc hoặc xóa từ khóa tìm kiếm để xem các khoản khác.'}</p>
                    <div class="empty-actions">
                        ${isCompletelyEmpty
                            ? `<button type="button" class="btn btn-primary" data-action="open-add">Ghi khoản đầu tiên</button>
                               <button type="button" class="btn btn-secondary" data-action="load-sample">Xem thử với dữ liệu mẫu</button>`
                            : `<button type="button" class="btn btn-secondary" data-action="reset-filters">Hiển thị tất cả</button>`}
                    </div>
                </div>
            `;
            return;
        }

        el.ledgerContainer.innerHTML = items.map((entry) => {
            const remaining = L.getRemainingAmount(entry);
            const paid = L.getPaidAmount(entry);
            const settled = remaining === 0;
            const isRec = entry.direction === 'receivable';
            const pct = entry.amount > 0 ? Math.min(100, Math.round((paid / entry.amount) * 100)) : 0;

            const dirLabel = isRec ? 'Họ nợ tôi' : 'Tôi nợ họ';
            const amountPrefix = settled ? '' : (isRec ? '+' : '-');
            const amountClass = settled ? 'amount-settled' : (isRec ? 'amount-receivable' : 'amount-payable');

            return `
                <article class="entry-row ${settled ? 'is-settled' : ''}" data-id="${escapeHTML(entry.id)}">
                    <div class="entry-main">
                        <div class="avatar ${settled ? 'avatar-neutral' : (isRec ? 'avatar-receivable' : 'avatar-payable')}" aria-hidden="true">
                            ${escapeHTML(getInitials(entry.person))}
                        </div>
                        <div class="entry-body">
                            <div class="entry-title-line">
                                <span class="entry-person">${escapeHTML(entry.person)}</span>
                                <span class="tag ${isRec ? 'tag-receivable' : 'tag-payable'}">${dirLabel}</span>
                                <span class="tag tag-category">${escapeHTML(entry.category || 'Khác')}</span>
                                ${buildDueTag(entry)}
                            </div>
                            ${entry.note ? `<p class="entry-note">${escapeHTML(entry.note)}</p>` : ''}
                            <div class="entry-meta">
                                <span>Ngày: ${formatDateVN(entry.date)}</span>
                                ${entry.dueDate ? `<span>Hẹn trả: ${formatDateVN(entry.dueDate)}</span>` : ''}
                                ${paid > 0 ? `<span>Gốc: ${L.formatVnd(entry.amount)}</span>` : ''}
                            </div>
                            ${paid > 0 && !settled ? `
                                <div class="progress-wrap">
                                    <div class="progress-track">
                                        <div class="progress-fill ${isRec ? 'progress-fill-receivable' : 'progress-fill-payable'}" style="width: ${pct}%"></div>
                                    </div>
                                    <div class="progress-text">Đã trả ${L.formatVnd(paid)} (${pct}%)</div>
                                </div>
                            ` : ''}
                        </div>
                    </div>

                    <div class="entry-right">
                        <div class="entry-amount mono ${amountClass}">
                            ${amountPrefix}${L.formatVnd(settled ? entry.amount : remaining)}
                        </div>
                        <div class="entry-actions">
                            ${!settled ? `
                                <button type="button" class="act-btn" data-action="pay" data-id="${escapeHTML(entry.id)}" title="Ghi nhận trả một phần hoặc xem lịch sử">
                                    ${ICONS.wallet}<span>Trả góp</span>
                                </button>
                                <button type="button" class="act-btn act-btn-settle" data-action="settle" data-id="${escapeHTML(entry.id)}" title="Đánh dấu đã trả xong toàn bộ">
                                    ${ICONS.check}<span>Tất toán</span>
                                </button>
                                <button type="button" class="act-btn act-icon-only" data-action="remind" data-id="${escapeHTML(entry.id)}" aria-label="Sao chép tin nhắn nhắc nợ" title="Sao chép tin nhắn nhắc nợ">
                                    ${ICONS.copy}
                                </button>
                            ` : `
                                <button type="button" class="act-btn" data-action="pay" data-id="${escapeHTML(entry.id)}" title="Xem lịch sử thanh toán">
                                    ${ICONS.wallet}<span>Lịch sử</span>
                                </button>
                            `}
                            <button type="button" class="act-btn act-icon-only" data-action="edit" data-id="${escapeHTML(entry.id)}" aria-label="Chỉnh sửa" title="Chỉnh sửa">
                                ${ICONS.edit}
                            </button>
                            <button type="button" class="act-btn act-icon-only act-btn-danger" data-action="delete" data-id="${escapeHTML(entry.id)}" aria-label="Xóa khoản này" title="Xóa">
                                ${ICONS.trash}
                            </button>
                        </div>
                    </div>
                </article>
            `;
        }).join('');
    }

    function renderPeopleView() {
        const query = state.query.trim().toLowerCase();
        const groups = L.groupByCounterparty(state.entries).filter((g) => {
            if (!query) return true;
            return g.name.toLowerCase().includes(query);
        });

        if (groups.length === 0) {
            el.ledgerContainer.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">${ICONS.book}</div>
                    <h3>Chưa có đối tác nào</h3>
                    <p>Khi bạn thêm các khoản nợ, sổ sẽ tự động gom nhóm và cấn trừ hai chiều theo từng người tại đây.</p>
                </div>
            `;
            return;
        }

        el.ledgerContainer.innerHTML = groups.map((g) => {
            const netClass = g.net > 0 ? 'amount-receivable' : (g.net < 0 ? 'amount-payable' : '');
            const netLabel = g.net > 0 ? 'Họ còn nợ ròng bạn' : (g.net < 0 ? 'Bạn còn nợ ròng họ' : 'Đã cân bằng');
            const avatarClass = g.net > 0 ? 'avatar-receivable' : (g.net < 0 ? 'avatar-payable' : 'avatar-neutral');

            return `
                <article class="person-card">
                    <div class="person-head">
                        <div class="person-identity">
                            <div class="avatar ${avatarClass}" aria-hidden="true">${escapeHTML(getInitials(g.name))}</div>
                            <div>
                                <div class="entry-person">${escapeHTML(g.name)}</div>
                                <div class="person-sub">
                                    ${g.openCount} khoản đang mở · ${g.settledCount} đã xong${g.overdueCount > 0 ? ` · ${g.overdueCount} quá hạn` : ''}
                                </div>
                            </div>
                        </div>
                        <div class="person-net-block">
                            <span class="person-net-label">${netLabel}</span>
                            <span class="person-net-val mono ${netClass}">${L.formatVnd(g.net, { signed: true })}</span>
                        </div>
                    </div>

                    <div class="person-breakdown">
                        <span>Họ nợ tôi: <strong class="mono amount-receivable">${L.formatVnd(g.receivable)}</strong></span>
                        <span>Tôi nợ họ: <strong class="mono amount-payable">${L.formatVnd(g.payable)}</strong></span>
                        <div class="person-breakdown-actions">
                            <button type="button" class="act-btn" data-action="filter-person" data-person="${escapeHTML(g.name)}">Xem chi tiết</button>
                            <button type="button" class="act-btn" data-action="quick-add-person" data-person="${escapeHTML(g.name)}">+ Ghi thêm</button>
                        </div>
                    </div>
                </article>
            `;
        }).join('');
    }

    function render() {
        renderOverview();
        renderPeopleDatalist();

        // Sync view tabs & filter bar visibility
        document.querySelectorAll('.seg-btn').forEach((btn) => {
            const active = btn.dataset.view === state.view;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
        });
        el.filterBar.hidden = state.view !== 'entries';
        el.sortSelect.hidden = state.view !== 'entries';

        document.querySelectorAll('.pill-btn').forEach((btn) => {
            btn.classList.toggle('is-active', btn.dataset.filter === state.filter);
        });

        if (state.view === 'people') {
            renderPeopleView();
        } else {
            renderEntriesView();
        }
    }

    // Modal Helpers
    function openModal(modalEl) {
        modalEl.hidden = false;
        document.body.style.overflow = 'hidden';
    }

    function closeModal(modalEl) {
        modalEl.hidden = true;
        if (el.entryModal.hidden && el.paymentModal.hidden) {
            document.body.style.overflow = '';
        }
    }

    function syncDirectionUI() {
        const checked = el.entryForm.querySelector('input[name="direction"]:checked');
        const dir = checked ? checked.value : 'receivable';
        el.entryPersonLabel.textContent = dir === 'receivable' ? 'Tên người nợ tôi' : 'Tên người tôi nợ';
        el.entryModal.querySelector('.modal-card').setAttribute('data-direction', dir);
    }

    function updateAmountPreview() {
        const val = L.parseVndAmount(el.entryAmount.value);
        if (!el.entryAmount.value.trim()) {
            el.entryAmountPreview.textContent = 'Hỗ trợ nhập nhanh: 50k, 1.5tr, 250.000';
        } else if (Number.isFinite(val) && val > 0) {
            el.entryAmountPreview.textContent = `= ${L.formatVnd(val)}`;
        } else {
            el.entryAmountPreview.textContent = 'Định dạng số tiền chưa hợp lệ';
        }
    }

    function openAddModal(prefill) {
        const opts = prefill || {};
        el.entryForm.reset();
        el.entryId.value = '';
        el.entryModalTitle.textContent = 'Ghi khoản mới';
        el.entrySubmitBtn.textContent = 'Lưu vào sổ';
        el.entryFormError.hidden = true;

        const dir = opts.direction || (state.filter === 'payable' ? 'payable' : 'receivable');
        const radio = el.entryForm.querySelector(`input[name="direction"][value="${dir}"]`);
        if (radio) radio.checked = true;

        el.entryPerson.value = opts.person || '';
        el.entryDate.value = L.todayISO();
        el.entryDue.value = '';
        el.entryCategory.value = 'Bạn bè';
        el.entryNote.value = '';

        syncDirectionUI();
        updateAmountPreview();
        openModal(el.entryModal);
        setTimeout(() => (opts.person ? el.entryAmount.focus() : el.entryPerson.focus()), 20);
    }

    function openEditModal(id) {
        const entry = state.entries.find((e) => e.id === id);
        if (!entry) return;

        el.entryId.value = entry.id;
        el.entryModalTitle.textContent = 'Chỉnh sửa khoản nợ';
        el.entrySubmitBtn.textContent = 'Cập nhật';
        el.entryFormError.hidden = true;

        const radio = el.entryForm.querySelector(`input[name="direction"][value="${entry.direction}"]`);
        if (radio) radio.checked = true;

        el.entryPerson.value = entry.person;
        el.entryAmount.value = entry.amount.toLocaleString('vi-VN');
        el.entryDate.value = entry.date || L.todayISO();
        el.entryDue.value = entry.dueDate || '';
        el.entryCategory.value = entry.category || 'Khác';
        el.entryNote.value = entry.note || '';

        syncDirectionUI();
        updateAmountPreview();
        openModal(el.entryModal);
        setTimeout(() => el.entryPerson.focus(), 20);
    }

    function openPaymentModal(id) {
        const entry = state.entries.find((e) => e.id === id);
        if (!entry) return;

        const remaining = L.getRemainingAmount(entry);
        const settled = remaining === 0;
        el.paymentEntryId.value = entry.id;
        el.paymentFormError.hidden = true;
        el.paymentForm.reset();
        el.paymentDate.value = L.todayISO();

        el.paymentModalTitle.textContent = settled ? 'Lịch sử thanh toán' : 'Ghi nhận thanh toán';
        el.paymentForm.hidden = settled;

        el.paymentSummaryBox.innerHTML = `
            <div>
                <div class="entry-person">${escapeHTML(entry.person)}</div>
                <div class="person-sub">${entry.direction === 'receivable' ? 'Người khác nợ tôi' : 'Tôi nợ người khác'} · Gốc ${L.formatVnd(entry.amount)}</div>
            </div>
            <div class="person-net-block">
                <span class="person-net-label">Còn lại</span>
                <span class="mono ${entry.direction === 'receivable' ? 'amount-receivable' : 'amount-payable'}" style="font-weight:700;font-size:1.05rem">${L.formatVnd(remaining)}</span>
            </div>
        `;

        const payments = entry.payments || [];
        if (payments.length > 0) {
            el.paymentHistorySection.hidden = false;
            el.paymentHistoryList.innerHTML = payments.slice().reverse().map((p) => `
                <li class="payment-history-item">
                    <div>
                        <strong>${formatDateVN(p.date)}</strong>
                        ${p.note ? `<div class="person-sub">${escapeHTML(p.note)}</div>` : ''}
                    </div>
                    <span class="mono" style="font-weight:600">${L.formatVnd(p.amount)}</span>
                </li>
            `).join('');
        } else {
            el.paymentHistorySection.hidden = true;
        }

        openModal(el.paymentModal);
        if (!settled) setTimeout(() => el.paymentAmount.focus(), 20);
    }

    // Export / Import JSON
    function exportBackup() {
        const payload = {
            app: 'SoNoCaNhan',
            version: L.SCHEMA_VERSION,
            exportedAt: new Date().toISOString(),
            entries: state.entries
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `sonocanhan-backup-${L.todayISO()}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Đã xuất tệp sao lưu JSON.');
    }

    function importBackupFile(file) {
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed = JSON.parse(String(reader.result || ''));
                const imported = L.validateImportPayload(parsed);
                if (imported.length === 0) {
                    showToast('Tệp không có khoản nợ hợp lệ nào.');
                    return;
                }
                commitChange(() => {
                    state.entries = imported;
                }, `Đã nhập thành công ${imported.length} khoản từ tệp sao lưu.`, true);
            } catch (err) {
                showToast(err.message || 'Không thể đọc tệp JSON.');
            }
        };
        reader.readAsText(file);
    }

    // Bind Events
    function bindEvents() {
        el.btnTheme.addEventListener('click', toggleTheme);
        el.btnOpenAdd.addEventListener('click', () => openAddModal());
        el.fabAdd.addEventListener('click', () => openAddModal());

        // Data Menu dropdown
        el.btnDataMenu.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = !el.dataMenu.hidden;
            el.dataMenu.hidden = isOpen;
            el.btnDataMenu.setAttribute('aria-expanded', String(!isOpen));
        });
        document.addEventListener('click', () => {
            if (!el.dataMenu.hidden) {
                el.dataMenu.hidden = true;
                el.btnDataMenu.setAttribute('aria-expanded', 'false');
            }
        });

        el.menuExport.addEventListener('click', exportBackup);
        el.menuImport.addEventListener('click', () => el.importFileInput.click());
        el.importFileInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) importBackupFile(file);
            e.target.value = '';
        });

        el.menuLoadSample.addEventListener('click', () => {
            commitChange(() => {
                state.entries = L.createSampleEntries();
                state.filter = 'open';
                state.view = 'entries';
            }, 'Đã nạp dữ liệu mẫu để bạn trải nghiệm.', true);
        });

        el.menuClearAll.addEventListener('click', () => {
            if (state.entries.length === 0) {
                showToast('Sổ đang trống sẵn rồi.');
                return;
            }
            if (confirm('Xóa toàn bộ các khoản nợ đang lưu trên máy? Bạn vẫn có thể Hoàn tác trong vài giây.')) {
                commitChange(() => {
                    state.entries = [];
                    localStorage.removeItem(L.LEGACY_STORAGE_KEY);
                    el.legacyBanner.hidden = true;
                }, 'Đã xóa toàn bộ dữ liệu.', true);
            }
        });

        // Legacy Migration Banner
        el.btnMigrateLegacy.addEventListener('click', () => {
            try {
                const legacy = JSON.parse(localStorage.getItem(L.LEGACY_STORAGE_KEY) || '[]');
                const converted = L.validateImportPayload(legacy);
                commitChange(() => {
                    state.entries = [...converted, ...state.entries];
                    localStorage.removeItem(L.LEGACY_STORAGE_KEY);
                    el.legacyBanner.hidden = true;
                }, `Đã chuyển ${converted.length} khoản nợ cũ sang sổ mới.`, true);
            } catch {
                showToast('Không thể chuyển dữ liệu cũ.');
            }
        });
        el.btnClearLegacy.addEventListener('click', () => {
            localStorage.removeItem(L.LEGACY_STORAGE_KEY);
            el.legacyBanner.hidden = true;
            showToast('Đã xóa dữ liệu cũ.');
        });

        // Quick filter KPI cards & overdue strip
        document.querySelectorAll('[data-quick-filter]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = btn.dataset.quickFilter;
                state.view = 'entries';
                state.filter = state.filter === target ? 'open' : target;
                render();
            });
        });
        el.btnFilterOverdueStrip.addEventListener('click', () => {
            state.view = 'entries';
            state.filter = 'overdue';
            render();
        });

        // View switcher, filters, search, sort
        document.querySelectorAll('.seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.view = btn.dataset.view;
                render();
            });
        });

        document.querySelectorAll('.pill-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.filter = btn.dataset.filter;
                render();
            });
        });

        el.searchInput.addEventListener('input', (e) => {
            state.query = e.target.value;
            render();
        });

        el.sortSelect.addEventListener('change', (e) => {
            state.sort = e.target.value;
            render();
        });

        // Event delegation on ledger list
        el.ledgerContainer.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const { action, id, person } = btn.dataset;

            if (action === 'open-add') {
                openAddModal();
            } else if (action === 'load-sample') {
                commitChange(() => {
                    state.entries = L.createSampleEntries();
                }, 'Đã nạp dữ liệu mẫu.', true);
            } else if (action === 'reset-filters') {
                state.filter = 'all';
                state.query = '';
                el.searchInput.value = '';
                render();
            } else if (action === 'edit') {
                openEditModal(id);
            } else if (action === 'pay') {
                openPaymentModal(id);
            } else if (action === 'settle') {
                const target = state.entries.find((item) => item.id === id);
                if (!target) return;
                commitChange(() => {
                    state.entries = state.entries.map((item) => item.id === id ? L.settleEntry(item) : item);
                }, `Đã tất toán khoản với ${target.person}.`, true);
            } else if (action === 'delete') {
                const target = state.entries.find((item) => item.id === id);
                if (!target) return;
                commitChange(() => {
                    state.entries = state.entries.filter((item) => item.id !== id);
                }, `Đã xóa khoản với ${target.person}.`, true);
            } else if (action === 'remind') {
                const target = state.entries.find((item) => item.id === id);
                if (!target) return;
                const msg = L.buildReminderMessage(target);
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(msg)
                        .then(() => showToast('Đã sao chép tin nhắn nhắc nợ vào khay nhớ tạm.'))
                        .catch(() => prompt('Sao chép tin nhắn dưới đây:', msg));
                } else {
                    prompt('Sao chép tin nhắn dưới đây:', msg);
                }
            } else if (action === 'filter-person') {
                state.view = 'entries';
                state.filter = 'all';
                state.query = person || '';
                el.searchInput.value = state.query;
                render();
            } else if (action === 'quick-add-person') {
                openAddModal({ person });
            }
        });

        // Entry Modal interactions
        el.entryForm.querySelectorAll('input[name="direction"]').forEach((r) => {
            r.addEventListener('change', syncDirectionUI);
        });
        el.entryAmount.addEventListener('input', updateAmountPreview);
        el.entryForm.querySelectorAll('[data-add-amount]').forEach((chip) => {
            chip.addEventListener('click', () => {
                const current = L.parseVndAmount(el.entryAmount.value);
                const next = (Number.isFinite(current) ? current : 0) + parseInt(chip.dataset.addAmount, 10);
                el.entryAmount.value = next.toLocaleString('vi-VN');
                updateAmountPreview();
            });
        });

        el.entryForm.addEventListener('submit', (e) => {
            e.preventDefault();
            el.entryFormError.hidden = true;
            const id = el.entryId.value;
            const direction = el.entryForm.querySelector('input[name="direction"]:checked').value;

            try {
                if (id) {
                    const existing = state.entries.find((item) => item.id === id);
                    const updated = L.createEntry({
                        ...existing,
                        direction,
                        person: el.entryPerson.value,
                        amount: el.entryAmount.value,
                        date: el.entryDate.value,
                        dueDate: el.entryDue.value,
                        category: el.entryCategory.value,
                        note: el.entryNote.value
                    });
                    commitChange(() => {
                        state.entries = state.entries.map((item) => item.id === id ? updated : item);
                    }, `Đã cập nhật khoản với ${updated.person}.`, false);
                } else {
                    const created = L.createEntry({
                        direction,
                        person: el.entryPerson.value,
                        amount: el.entryAmount.value,
                        date: el.entryDate.value,
                        dueDate: el.entryDue.value,
                        category: el.entryCategory.value,
                        note: el.entryNote.value
                    });
                    commitChange(() => {
                        state.entries.unshift(created);
                    }, `Đã ghi khoản ${direction === 'receivable' ? 'họ nợ tôi' : 'tôi nợ họ'} với ${created.person}.`, false);
                }
                closeModal(el.entryModal);
            } catch (err) {
                el.entryFormError.textContent = err.message;
                el.entryFormError.hidden = false;
            }
        });

        // Payment Modal interactions
        el.paymentPctChips.querySelectorAll('[data-pay-pct]').forEach((chip) => {
            chip.addEventListener('click', () => {
                const entry = state.entries.find((item) => item.id === el.paymentEntryId.value);
                if (!entry) return;
                const rem = L.getRemainingAmount(entry);
                const pct = parseFloat(chip.dataset.payPct);
                const amt = pct >= 1 ? rem : Math.max(1000, Math.round((rem * pct) / 1000) * 1000);
                el.paymentAmount.value = Math.min(rem, amt).toLocaleString('vi-VN');
            });
        });

        el.paymentForm.addEventListener('submit', (e) => {
            e.preventDefault();
            el.paymentFormError.hidden = true;
            const id = el.paymentEntryId.value;
            const entry = state.entries.find((item) => item.id === id);
            if (!entry) return;

            try {
                const updated = L.recordPayment(entry, {
                    amount: el.paymentAmount.value,
                    date: el.paymentDate.value,
                    note: el.paymentNote.value
                });
                const isDone = L.isSettled(updated);
                commitChange(() => {
                    state.entries = state.entries.map((item) => item.id === id ? updated : item);
                }, isDone ? `Đã tất toán xong khoản với ${entry.person}!` : `Đã ghi nhận thanh toán cho ${entry.person}.`, true);
                closeModal(el.paymentModal);
            } catch (err) {
                el.paymentFormError.textContent = err.message;
                el.paymentFormError.hidden = false;
            }
        });

        // Close modals via buttons or backdrop
        document.querySelectorAll('[data-close-modal]').forEach((btn) => {
            btn.addEventListener('click', () => {
                closeModal(document.getElementById(btn.dataset.closeModal));
            });
        });
        [el.entryModal, el.paymentModal].forEach((modal) => {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeModal(modal);
            });
        });

        // Keyboard shortcuts: N (new), / (search), Escape (close modal)
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (!el.entryModal.hidden) closeModal(el.entryModal);
                if (!el.paymentModal.hidden) closeModal(el.paymentModal);
                return;
            }
            const tag = (e.target && e.target.tagName) || '';
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            if (!el.entryModal.hidden || !el.paymentModal.hidden) return;

            if (e.key === 'n' || e.key === 'N') {
                e.preventDefault();
                openAddModal();
            } else if (e.key === '/') {
                e.preventDefault();
                el.searchInput.focus();
            }
        });
    }

    function cacheElements() {
        const ids = [
            'btn-theme', 'btn-data-menu', 'data-menu', 'menu-export', 'menu-import',
            'menu-load-sample', 'menu-clear-all', 'import-file-input', 'btn-open-add', 'fab-add',
            'legacy-banner', 'legacy-banner-text', 'btn-migrate-legacy', 'btn-clear-legacy',
            'net-status-pill', 'net-balance-value', 'meta-open-count', 'meta-settled-count',
            'ratio-receivable', 'ratio-payable', 'ratio-rec-pct', 'ratio-pay-pct',
            'overdue-alert-strip', 'overdue-strip-text', 'btn-filter-overdue-strip',
            'kpi-rec-amount', 'kpi-rec-count', 'kpi-pay-amount', 'kpi-pay-count',
            'filter-bar', 'search-input', 'sort-select', 'ledger-container',
            'entry-modal', 'entry-modal-title', 'entry-form', 'entry-id', 'entry-person',
            'entry-person-label', 'people-datalist', 'entry-amount', 'entry-amount-preview',
            'entry-date', 'entry-due', 'entry-category', 'entry-note', 'entry-form-error', 'entry-submit-btn',
            'payment-modal', 'payment-modal-title', 'payment-summary-box', 'payment-form',
            'payment-entry-id', 'payment-amount', 'payment-pct-chips', 'payment-date',
            'payment-note', 'payment-form-error', 'payment-history-section', 'payment-history-list',
            'toast-region'
        ];
        ids.forEach((id) => {
            const camel = id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            el[camel] = document.getElementById(id);
        });
        el.overdueStrip = el.overdueAlertStrip;
    }

    document.addEventListener('DOMContentLoaded', () => {
        cacheElements();
        initTheme();
        state.entries = loadEntries();
        checkLegacyData();
        bindEvents();
        render();
    });
})();
