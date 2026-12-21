/* =====================================================================
         * 模組 4：Toast 提示、彈窗、深色模式與摺疊控制
         * ===================================================================== */
        let copyToastTimer = null;
        // 每筆待確認刪除項目各自持有 2 秒倒數計時器；堆疊尾端為最近被刪除的一筆
        const pendingDeleteBuffer = [];
        const PENDING_DELETE_DELAY_MS = 2000;

        function showCopyToast(html, ms = 2200) {
            const toast = document.getElementById('copyToast');
            if (!toast) return;
            clearTimeout(copyToastTimer);
            toast.innerHTML = html;
            toast.style.display = 'inline-flex';
            if (ms > 0) {
                copyToastTimer = setTimeout(() => { toast.style.display = 'none'; }, ms);
            }
        }

        function updateDeleteToastBanner() {
            if (pendingDeleteBuffer.length === 0) {
                clearTimeout(copyToastTimer);
                const toast = document.getElementById('copyToast');
                if (toast) toast.style.display = 'none';
                return;
            }
            const latest = pendingDeleteBuffer[pendingDeleteBuffer.length - 1];
            const extraCount = pendingDeleteBuffer.length - 1;
            const extraSuffix = extraCount > 0 ? ` · 另有 ${extraCount} 筆待刪` : '';
            showCopyToast(
                `<div class="d-flex flex-column text-start me-2" style="min-width: 0; max-width: 68vw;">
                    <span class="text-truncate"><i class="fas fa-hourglass-half text-warning me-1"></i>已移除「${escapeHtmlAttr(latest.item.name)}」</span>
                    <small class="text-white-50" style="font-size: 0.72rem; line-height: 1.2;">2 秒後正式刪除${extraSuffix}</small>
                </div>
                <button type="button" class="toast-undo-btn flex-shrink-0" onclick="undoLastDeletedExpense()">復原</button>`,
                PENDING_DELETE_DELAY_MS + 150
            );
        }

        function commitPendingDeleteById(targetId) {
            const sid = String(targetId || '').trim();
            const bufIdx = pendingDeleteBuffer.findIndex(e => String(e.item.id) === sid);
            if (bufIdx === -1) return;
            const [entry] = pendingDeleteBuffer.splice(bufIdx, 1);
            clearTimeout(entry.timerId);

            const { item, delIso, wasLocalOnlyPrivate } = entry;
            const nowTs = Date.now();
            const itemUpdatedTs = parseIsoTs(item?.updatedAt);
            const delTs = parseIsoTs(delIso);
            // 確保刪除時間戳嚴格大於項目 updatedAt，避免雲端舊版本時間戳反超復活
            const effectiveDelTs = Math.max(
                nowTs,
                Number.isFinite(delTs) ? delTs : 0,
                Number.isFinite(itemUpdatedTs) ? itemUpdatedTs + 1 : 0
            );
            const effectiveDelIso = new Date(effectiveDelTs).toISOString();

            recordLocalVaultMutation('delete', item, `刪除於 ${item.dayLabel} [${sid}]`, item, getCurrentOperatorName(item.payer));
            clearPendingEditedIds([sid]);

            if (wasLocalOnlyPrivate) {
                updateDeleteToastBanner();
                return;
            }

            markExpensesDeleted([sid], effectiveDelIso);
            markPendingCloudDeleteIds([sid]);
            if (!isApplyingCloudData) {
                if (isCloudAutoSyncEnabled() && (isSyncHeldUntilAction() || isProtectedHoldRequired())) {
                    clearAllGuardFlags();
                } else if (isSyncHeldUntilAction()) {
                    setSyncHeldUntilAction(false);
                }
                if (isCloudAutoSyncEnabled() && getGasSyncUrl() && !isBrowserOffline()) {
                    enqueueCloudSync({ silent: true, mergeBeforePush: true, forceOverwrite: false, touchedIds: new Set([sid]) });
                } else {
                    markOfflinePendingMutation({ touchedIds: [sid], hasDelete: true });
                    if (isBrowserOffline()) {
                        updateCloudSyncBadge('離線待同步', 'secondary');
                    }
                }
            }
            updateDeleteToastBanner();
        }

        let isFlushingPendingDeletes = false;
        function flushAllPendingDeletesImmediately() {
            if (isFlushingPendingDeletes || pendingDeleteBuffer.length === 0) return;
            isFlushingPendingDeletes = true;
            try {
                const ids = pendingDeleteBuffer.map(e => String(e.item.id));
                ids.forEach(id => commitPendingDeleteById(id));
            } finally {
                isFlushingPendingDeletes = false;
            }
        }

        function undoLastDeletedExpense() {
            if (pendingDeleteBuffer.length === 0) return;
            const entry = pendingDeleteBuffer.pop();
            clearTimeout(entry.timerId);

            const { item, index } = entry;
            const records = getExpenses();
            if (!records.some(x => String(x.id) === String(item.id))) {
                const insertIdx = Math.min(Math.max(0, index), records.length);
                records.splice(insertIdx, 0, { ...item });
                localStorage.setItem(SK.expenses, JSON.stringify(records));
                updateCalculations(false);
            }

            if (pendingDeleteBuffer.length > 0) {
                updateDeleteToastBanner();
            } else {
                clearTimeout(copyToastTimer);
                const toast = document.getElementById('copyToast');
                if (toast) toast.style.display = 'none';
            }
            showCopyToast(`<i class="fas fa-undo text-success me-1"></i> 已復原「${escapeHtmlAttr(item.name)}」`, 2000);
        }

        function resolveInitialThemeMode() {
            try {
                const urlTheme = new URLSearchParams(window.location.search).get('theme');
                if (urlTheme === 'dark' || urlTheme === 'light') return urlTheme;
            } catch {}
            try {
                if (window.parent && window.parent !== window) {
                    const parentTheme = window.parent.document?.documentElement?.getAttribute('data-theme');
                    if (parentTheme === 'dark' || parentTheme === 'light') return parentTheme;
                }
            } catch {}
            try {
                const parentSaved = localStorage.getItem(PARENT_THEME_STORAGE_KEY);
                if (parentSaved === 'dark' || parentSaved === 'light') return parentSaved;
                const localSaved = localStorage.getItem(THEME_STORAGE_KEY);
                if (localSaved === 'dark' || localSaved === 'light') return localSaved;
            } catch {}
            return 'light';
        }

        function postMessageToParent(payload) {
            try {
                if (window.parent && window.parent !== window) {
                    const targetOrigin = resolveAllowedParentOrigin();
                    window.parent.postMessage(payload, targetOrigin);
                    if (targetOrigin !== '*') {
                        window.parent.postMessage(payload, '*');
                    }
                }
            } catch {}
        }

        function notifyParentThemeChange(mode) {
            const normalized = mode === 'dark' ? 'dark' : 'light';
            try { localStorage.setItem(PARENT_THEME_STORAGE_KEY, normalized); } catch {}
            postMessageToParent({ type: 'THEME_MODE_CHANGED', mode: normalized, theme: normalized });
        }

        function applyThemeMode(mode) {
            const normalized = mode === 'dark' ? 'dark' : 'light';
            const isDark = normalized === 'dark';
            document.documentElement.setAttribute('data-theme', normalized);
            const btn = document.getElementById('themeToggleBtn');
            if (btn) {
                btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
                const label = isDark ? '切換淺色模式' : '切換深色模式';
                btn.setAttribute('title', label);
                btn.setAttribute('aria-label', label);
            }
            const icon = document.getElementById('themeToggleIcon');
            if (icon) icon.className = isDark ? 'fas fa-sun' : 'fas fa-moon';
            try { localStorage.setItem(THEME_STORAGE_KEY, normalized); } catch {}
        }

        function toggleThemeMode() {
            const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
            const next = cur === 'dark' ? 'light' : 'dark';
            applyThemeMode(next);
            notifyParentThemeChange(next);
        }

        function applyHostTripConfigMessage(data) {
            if (!data || typeof data !== 'object') return;
            const incomingTripId = sanitizeTripId(data.tripId || data.trip, '');
            const targetTripId = incomingTripId || TRIP_CONFIG.tripId;
            const reg = getTripsRegistry();
            const baseCfg = reg[targetTripId]
                ? sanitizeTripConfig(reg[targetTripId])
                : { ...DEFAULT_TRIP_CONFIG, tripId: targetTripId };

            const patch = buildHostOverridePatch(data, baseCfg);
            const hasForce = Boolean(data.forceOverride);
            const isDifferentTrip = targetTripId !== TRIP_CONFIG.tripId;

            if (isDifferentTrip || hasForce || Object.keys(patch).length > 0) {
                flushAllPendingDeletesImmediately();
                const merged = saveTripToRegistry({ ...baseCfg, ...patch, tripId: targetTripId });
                localStorage.setItem(GLOBAL_ACTIVE_TRIP_ID_KEY, merged.tripId);
                refreshDerivedConfigGlobals(merged);
                if (HAS_FOREIGN_CURR && Number(patch.defaultRate100ToBase) > 0 && !localStorage.getItem(SK.rate)) {
                    localStorage.setItem(SK.rate, Number(patch.defaultRate100ToBase).toFixed(2));
                }
                initDynamicConfigUI();
                if (document.getElementById('tab-settings')?.classList.contains('active')) {
                    populateSettingsFormFromConfig();
                }
                if (isDifferentTrip && getGasSyncUrl() && isCloudAutoSyncEnabled() && !isBrowserOffline() && !isProtectedHoldRequired() && !isSyncHeldUntilAction()) {
                    syncFromGoogleSheet(true);
                }
            }
        }

        function notifyHostIframeReady() {
            postMessageToParent({
                type: 'EXPENSE_IFRAME_READY',
                source: 'expense-final',
                tripId: TRIP_CONFIG.tripId
            });
        }

        window.addEventListener('message', (event) => {
            const data = event && event.data;
            if (!data || typeof data !== 'object') return;
            if (data.type === 'SET_THEME_MODE' || data.type === 'THEME_MODE_CHANGED') {
                const incoming = data.mode || data.theme;
                if (incoming === 'dark' || incoming === 'light') applyThemeMode(incoming);
            } else if (data.type === 'SET_TRIP_ID') {
                const incomingTheme = data.mode || data.theme;
                if (incomingTheme === 'dark' || incomingTheme === 'light') applyThemeMode(incomingTheme);
                applyHostTripConfigMessage(data);
            }
        });

        window.addEventListener('storage', (event) => {
            if (!event || !event.key) return;
            if (event.key === THEME_STORAGE_KEY || event.key === PARENT_THEME_STORAGE_KEY) {
                if (event.newValue === 'dark' || event.newValue === 'light') applyThemeMode(event.newValue);
            }
        });

        let activeActionConfirmHiddenHandler = null;
        function showActionConfirmModal({ titleHtml, descHtml, buttons = [], onCancel = null }) {
            const modalEl = document.getElementById('actionConfirmModal');
            if (!modalEl || !window.bootstrap?.Modal) {
                if (confirm((descHtml || '').replace(/<[^>]+>/g, ' '))) {
                    if (buttons[0]?.onClick) buttons[0].onClick();
                } else if (typeof onCancel === 'function') {
                    onCancel();
                }
                return;
            }
            if (activeActionConfirmHiddenHandler) {
                modalEl.removeEventListener('hidden.bs.modal', activeActionConfirmHiddenHandler);
                activeActionConfirmHiddenHandler = null;
            }
            document.getElementById('actionConfirmModalTitle').innerHTML = titleHtml || '確認操作';
            document.getElementById('actionConfirmModalDesc').innerHTML = descHtml || '';
            const btnsEl = document.getElementById('actionConfirmModalButtons');
            btnsEl.innerHTML = '';
            const instance = window.bootstrap.Modal.getOrCreateInstance(modalEl);

            let decidedByButton = false;
            const hiddenHandler = () => {
                if (activeActionConfirmHiddenHandler === hiddenHandler) {
                    activeActionConfirmHiddenHandler = null;
                }
                if (!decidedByButton && typeof onCancel === 'function') {
                    onCancel();
                }
            };
            activeActionConfirmHiddenHandler = hiddenHandler;
            modalEl.addEventListener('hidden.bs.modal', hiddenHandler, { once: true });

            const styles = {
                primary: 'btn btn-primary text-start p-2.5',
                success: 'btn btn-success text-start p-2.5',
                danger: 'btn btn-danger text-start p-2.5',
                'outline-danger': 'btn btn-outline-danger text-start p-2.5',
                secondary: 'btn btn-outline-secondary text-start p-2.5'
            };
            buttons.forEach(b => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = styles[b.variant] || styles.primary;
                btn.style.borderRadius = '12px';
                btn.innerHTML = `<div class="fw-bold small">${b.label}</div>${b.sublabel ? `<div style="font-size:0.74rem;opacity:0.9;">${b.sublabel}</div>` : ''}`;
                btn.onclick = () => {
                    decidedByButton = true;
                    instance.hide();
                    if (b.onClick) setTimeout(b.onClick, 120);
                };
                btnsEl.appendChild(btn);
            });
            instance.show();
        }

        function openInputPromptModal({ titleHtml, fields = [], confirmLabel = '確定' }) {
            return new Promise(resolve => {
                const modalEl = document.getElementById('inputPromptModal');
                if (!modalEl || !window.bootstrap?.Modal) {
                    const out = {};
                    for (const f of fields) {
                        const ans = prompt(f.label || '請輸入', f.defaultValue || '');
                        if (ans === null) return resolve(null);
                        out[f.id] = ans;
                    }
                    return resolve(out);
                }
                document.getElementById('inputPromptModalTitle').innerHTML = titleHtml;
                const wrap = document.getElementById('inputPromptFieldsWrap');
                wrap.innerHTML = '';
                const confirmBtn = document.getElementById('inputPromptConfirmBtn');
                confirmBtn.textContent = confirmLabel;
                const inputs = {};

                fields.forEach((f, idx) => {
                    const div = document.createElement('div');
                    if (f.label) div.innerHTML = `<label class="form-label small text-muted mb-1">${f.label}</label>`;
                    const inp = document.createElement('input');
                    inp.type = f.type || 'text';
                    inp.className = 'form-control form-control-sm';
                    inp.placeholder = f.placeholder || '';
                    inp.value = f.defaultValue || '';
                    div.appendChild(inp);
                    wrap.appendChild(div);
                    inputs[f.id] = inp;
                    if (idx === 0) setTimeout(() => { inp.focus(); inp.select(); }, 180);
                });

                let done = false;
                const instance = window.bootstrap.Modal.getOrCreateInstance(modalEl);
                const submit = () => {
                    if (done) return; done = true;
                    const res = {};
                    Object.keys(inputs).forEach(k => res[k] = inputs[k].value);
                    instance.hide();
                    resolve(res);
                };
                confirmBtn.onclick = submit;
                modalEl.addEventListener('hidden.bs.modal', () => { if (!done) { done = true; resolve(null); } }, { once: true });
                instance.show();
            });
        }

        function setCollapsibleElementState({ bodyId, btnId, hintId, chevId, open }) {
            document.getElementById(bodyId)?.classList.toggle('open', open);
            document.getElementById(btnId)?.setAttribute('aria-expanded', String(open));
            const hint = document.getElementById(hintId);
            if (hint) hint.textContent = open ? '展開中' : '已收合';
            const chev = document.getElementById(chevId);
            if (chev) chev.style.transform = open ? 'rotate(180deg)' : 'rotate(0deg)';
        }

        const ZONE_MAP = {
            addForm: { key: () => `${SK.expenses}_addFormOpen`, def: false, body: 'addFormZoneCollapsibleBody', btn: 'addFormZoneToggleBtn', hint: 'addFormZoneExpandHint', chev: 'addFormZoneChevron' },
            ledger: { key: () => SK.ledgerOpen, def: false, body: 'ledgerZoneCollapsibleBody', btn: 'ledgerZoneToggleBtn', hint: 'ledgerZoneExpandHint', chev: 'ledgerZoneChevron' },
            settlement: { key: () => SK.settlementOpen, def: true, body: 'settlementZoneCollapsibleBody', btn: 'settlementZoneToggleBtn', hint: 'settlementZoneExpandHint', chev: 'settlementZoneChevron' },
            dataSuite: { key: () => SK.dataSuiteOpen, def: false, body: 'dataSuiteCollapsibleBody', btn: 'dataSuiteToggleBtn', hint: 'dataSuiteExpandHint', chev: 'dataSuiteChevron' }
        };

        function isZoneExpanded(name) {
            const z = ZONE_MAP[name];
            const raw = localStorage.getItem(z.key());
            return raw === null ? z.def : raw === 'true';
        }

        function applyZoneAccordionState(name, open) {
            const z = ZONE_MAP[name];
            setCollapsibleElementState({ bodyId: z.body, btnId: z.btn, hintId: z.hint, chevId: z.chev, open });
        }

        function toggleZoneAccordion(name, force = null) {
            const next = typeof force === 'boolean' ? force : !isZoneExpanded(name);
            localStorage.setItem(ZONE_MAP[name].key(), String(next));
            applyZoneAccordionState(name, next);
            if (name === 'dataSuite') syncDataSuiteHeaderSummary();
            if (name === 'ledger') {
                if (!next) dayTileOpenedLedgerDay = null;
                syncLedgerDayChipsUI();
            }
        }

        function toggleEmergencyRescueAccordion(force = null) {
            emergencyRescueExpanded = typeof force === 'boolean' ? force : !emergencyRescueExpanded;
            setCollapsibleElementState({
                bodyId: 'emergencyRescueCollapsibleBody',
                btnId: 'emergencyRescueToggleBtn',
                hintId: 'emergencyRescueExpandHint',
                chevId: 'emergencyRescueChevron',
                open: emergencyRescueExpanded
            });
            if (emergencyRescueExpanded) renderLocalVaultUI();
        }

/* =====================================================================
         * 模組 7：消費新增 / 編輯 / 刪除與 UI 渲染
         * ===================================================================== */
        const expandedDayGroups = new Set(), editingExpenseIds = new Set();

        const expandedLedgerCategories = new Set();
        const CATEGORY_DOT_PALETTE = ['#2563EB', '#0D9488', '#D97706', '#8B5CF6', '#EC4899', '#06B6D4', '#F97316', '#6366F1'];

        const KNOWN_CATEGORY_ICONS = {
            '用餐': 'fa-utensils',
            '餐飲': 'fa-utensils',
            '飲食': 'fa-utensils',
            '交通': 'fa-train-subway',
            '門票': 'fa-ticket',
            '景點': 'fa-ticket',
            '購物': 'fa-bag-shopping',
            '住宿': 'fa-bed',
            '娛樂': 'fa-masks-theater',
            '其他': 'fa-receipt'
        };

        function getCategoryAccentColor(catName) {
            const idx = DEFAULT_CATEGORIES.indexOf(catName);
            if (idx >= 0) return CATEGORY_DOT_PALETTE[idx % CATEGORY_DOT_PALETTE.length];
            let hash = 0;
            for (let i = 0; i < String(catName).length; i++) hash = (hash * 31 + catName.charCodeAt(i)) >>> 0;
            return CATEGORY_DOT_PALETTE[hash % CATEGORY_DOT_PALETTE.length];
        }

        function renderCategoryBadgeHtml(catName, color) {
            const clean = String(catName || '其他').trim();
            const faIcon = KNOWN_CATEGORY_ICONS[clean];
            const bg = `${color}1F`;
            const border = `${color}4D`;
            if (faIcon) {
                return `<span class="cat-stream-badge" style="background:${bg};border-color:${border};color:${color};"><i class="fas ${faIcon}"></i></span>`;
            }
            const chars = Array.from(clean);
            const glyph = chars.slice(0, 2).join('') || '?';
            return `<span class="cat-stream-badge" style="background:${bg};border-color:${border};color:${color};"><span class="cat-stream-glyph">${escapeHtmlAttr(glyph)}</span></span>`;
        }

        function toggleLedgerCategory(catName) {
            const key = String(catName || '其他');
            if (expandedLedgerCategories.has(key)) expandedLedgerCategories.delete(key);
            else expandedLedgerCategories.add(key);
            updateCalculations(false);
        }


        function selectFormCurrency(curr) {
            const norm = (HAS_FOREIGN_CURR && String(curr).toUpperCase() === FOREIGN_CURR) ? FOREIGN_CURR : BASE_CURR;
            document.getElementById('expCurrency').value = norm;
            document.querySelectorAll('#expCurrencyToggle .type-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.currency === norm));
        }

        function selectFormCategory(cat) {
            document.getElementById('expCategory').value = cat;
            document.querySelectorAll('#expCategoryToggle .category-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.category === cat));
        }

        function syncFormSplitButtonsUI() {
            document.querySelectorAll('#expSplitToggle .split-member-btn').forEach(b => b.classList.toggle('active', formSplitMembers.includes(b.dataset.member)));
            const lbl = document.getElementById('expSplitLabel');
            if (lbl) lbl.textContent = `分攤成員（目前除 ${formatShareNumber(getTotalSharesForList(formSplitMembers))} 份）`;
        }

        function setFormSplitPreset(preset) {
            if (preset === 'payer') {
                const payer = document.getElementById('expPayer')?.value || TRIP_CONFIG.defaultPayer || ALL_MEMBERS[0];
                formSplitMembers = [ALL_MEMBERS.includes(payer) ? payer : ALL_MEMBERS[0]];
            } else {
                formSplitMembers = [...ALL_MEMBERS];
            }
            syncFormSplitButtonsUI();
        }

        function onFormPayerChange(payer) {
            if ((TRIP_CONFIG.defaultSplitMode || 'all') === 'payer') {
                formSplitMembers = [ALL_MEMBERS.includes(payer) ? payer : ALL_MEMBERS[0]];
                syncFormSplitButtonsUI();
            }
        }

        function toggleFormSplitMember(m) {
            const domSelected = Array.from(document.querySelectorAll('#expSplitToggle .split-member-btn.active'))
                .map(b => String(b.dataset.member || '').trim())
                .filter(Boolean);
            if (domSelected.length > 0 && Array.isArray(ALL_MEMBERS)) {
                formSplitMembers = ALL_MEMBERS.filter(x => domSelected.includes(x));
            }

            if (formSplitMembers.includes(m)) {
                if (formSplitMembers.length <= 1) return showCopyToast(`<i class="fas fa-info-circle text-warning me-1"></i> 至少需保留 1 位分攤成員`, 1500);
                formSplitMembers = formSplitMembers.filter(x => x !== m);
            } else {
                formSplitMembers = ALL_MEMBERS.filter(x => formSplitMembers.includes(x) || x === m);
            }
            syncFormSplitButtonsUI();
        }

        function addExpense(e) {
            e.preventDefault();
            const [, dayLabel] = document.getElementById('expDate').value.split('|');
            const meta = dayMetaList.find(d => d.dayLabel === dayLabel) || dayMetaList[0];
            const payer = document.getElementById('expPayer').value;
            const category = document.getElementById('expCategory').value;
            // 直接從 DOM active 按鈕讀取分攤成員，確保 UI 狀態與資料一致
            const activeBtnMembers = Array.from(
                document.querySelectorAll('#expSplitToggle .split-member-btn.active')
            ).map(btn => String(btn.dataset.member || '').trim()).filter(Boolean);
            const orderedActive = ALL_MEMBERS.filter(m => activeBtnMembers.includes(m));
            const splitWith = orderedActive.length
                ? orderedActive
                : (formSplitMembers.length ? [...formSplitMembers] : [...ALL_MEMBERS]);
            formSplitMembers = [...splitWith];
            const splitShares = {}; splitWith.forEach(m => splitShares[m] = getMemberDefaultShare(m));
            const amount = parseFloat(document.getElementById('expAmount').value);
            if (isNaN(amount) || amount < 0) return;

            const nowIso = new Date().toISOString();
            const operator = getCurrentOperatorName(payer);
            const chosenCurr = document.getElementById('expCurrency').value;
            const currentRate100 = HAS_FOREIGN_CURR ? (parseFloat(document.getElementById('rateForeign100')?.value) || DEFAULT_RATE) : 100;
            const newItem = {
                id: `exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                date: meta.date, dayLabel, payer, category,
                expType: resolveExpenseType({ payer, splitWith }),
                splitWith, splitShares,
                name: document.getElementById('expName').value.trim() || category,
                currency: chosenCurr,
                amount,
                ...(chosenCurr !== BASE_CURR && currentRate100 > 0 ? { rate100ToBase: Number(currentRate100.toFixed(4)) } : {}),
                cloudSynced: false,
                createdBy: operator,
                createdAt: nowIso,
                updatedBy: operator,
                updatedAt: nowIso
            };

            const records = getExpenses();
            records.unshift(newItem);
            setLocalClearedState(false);
            recordLocalVaultMutation('create', newItem, `新增於 ${dayLabel}`, null, operator);
            if (isPurePrivateExpense(newItem) && !shouldUploadPrivateExpenses()) {
                newItem.cloudSynced = false;
                localStorage.setItem(SK.expenses, JSON.stringify(records));
            } else {
                saveExpenses(records, { touchedIds: new Set([newItem.id]) });
            }

            document.getElementById('expName').value = '';
            document.getElementById('expAmount').value = '';

            // 切到該筆天數篩選、自動展開外層流水帳、並只開啟當天的該類別
            const filterDaySel = document.getElementById('filterDaySelect');
            if (filterDaySel) filterDaySel.value = dayLabel;
            document.querySelectorAll('#ledgerDayChipStrip .ledger-day-chip').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.day === dayLabel);
            });
            expandedGroupsBeforeSingleDay = null;

            localStorage.setItem(SK.ledgerOpen, 'true');
            applyZoneAccordionState('ledger', true);

            expandedDayGroups.clear();
            expandedDayGroups.add(dayLabel);
            expandedLedgerCategories.clear();
            expandedLedgerCategories.add(newItem.category || '其他');

            toggleZoneAccordion('addForm', false);
            updateCalculations(false);
            showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已新增：${escapeHtmlAttr(newItem.name)} (${formatItemCurrencyAmount(newItem.currency, newItem.amount)})`, 2200);
        }

        const dirtyEditingExpenseIds = new Set();
        const editingDraftSnapshots = new Map();

        function cloneExpenseSnapshot(item) {
            if (!item || typeof item !== 'object') return null;
            return {
                ...item,
                splitWith: Array.isArray(item.splitWith) ? [...item.splitWith] : [],
                ...(item.splitShares ? { splitShares: { ...item.splitShares } } : {})
            };
        }

        function getEditingDraftItem(id) {
            const sid = String(id || '').trim();
            if (!sid) return null;
            if (editingDraftSnapshots.has(sid)) {
                return editingDraftSnapshots.get(sid);
            }
            const realItem = getExpenses().find(x => String(x.id) === sid);
            if (!realItem) return null;
            const draft = cloneExpenseSnapshot(realItem);
            editingDraftSnapshots.set(sid, draft);
            return draft;
        }

        function discardExpenseEditDraft(id) {
            const sid = String(id || '').trim();
            if (!sid) return;
            editingDraftSnapshots.delete(sid);
            editingExpenseIds.delete(sid);
            dirtyEditingExpenseIds.delete(sid);
            expandedEditMoreFieldsIds.delete(sid);
            expandedEditShareIds.delete(sid);
        }

        function toggleExpenseEdit(id) {
            const sid = String(id || '').trim();
            if (!sid) return;
            const isCurrentlyOpen = editingExpenseIds.has(sid);
            if (isCurrentlyOpen) {
                const wasDirty = dirtyEditingExpenseIds.has(sid);
                discardExpenseEditDraft(sid);
                updateCalculations(false);
                if (wasDirty) {
                    showCopyToast(`<i class="fas fa-times-circle text-secondary me-1"></i> 已收合（未按儲存，修改未套用）`, 2000);
                }
            } else {
                dirtyEditingExpenseIds.delete(sid);
                const curItem = getExpenses().find(x => String(x.id) === sid);
                if (curItem) {
                    editingDraftSnapshots.set(sid, cloneExpenseSnapshot(curItem));
                }
                editingExpenseIds.add(sid);
                updateCalculations(false);
            }
        }

        function handleItemMutationSync(records, idx, prevItem, updatedItem) {
            const itemId = String(updatedItem.id).trim();
            if (prevItem?.detachedFromCloud === true || updatedItem?.detachedFromCloud === true) {
                updatedItem.detachedFromCloud = true;
                updatedItem.cloudSynced = false;
                delete updatedItem.cloudId;
                clearPendingEditedIds([itemId]);
                dirtyEditingExpenseIds.delete(itemId);
                records[idx] = updatedItem;
                localStorage.setItem(SK.expenses, JSON.stringify(records));
                return;
            }
            const wasLocalOnlyPrivate = isLocalOnlyPrivateExpense(prevItem);
            const isNowPrivate = isPurePrivateExpense(updatedItem);
            const alreadySyncedToCloud = Boolean(prevItem?.cloudSynced && prevItem?.cloudId);

            if (!wasLocalOnlyPrivate && alreadySyncedToCloud) {
                updatedItem.cloudSynced = true;
                updatedItem.cloudId = String(prevItem.cloudId);
                unmarkExpensesDeleted([itemId]);
                clearPendingCloudDeleteIds([itemId]);
                saveExpenses(records, { touchedIds: new Set([itemId]) });
                return;
            }

            if (wasLocalOnlyPrivate && !isNowPrivate) {
                const nowIso = updatedItem.updatedAt || new Date().toISOString();
                updatedItem.cloudSynced = Boolean(prevItem?.cloudSynced && prevItem?.cloudId);
                updatedItem.updatedAt = nowIso;
                records[idx] = updatedItem;
                unmarkExpensesDeleted([itemId]);
                clearPendingCloudDeleteIds([itemId]);
                appendLocalOpLog('public_convert', updatedItem, `個人帳轉為公帳 [${itemId}]`, prevItem);
                saveExpenses(records, { touchedIds: new Set([itemId]) });
                return;
            }

            if (!isNowPrivate) {
                updatedItem.cloudSynced = false;
                records[idx] = updatedItem;
                unmarkExpensesDeleted([itemId]);
                clearPendingCloudDeleteIds([itemId]);
                saveExpenses(records, { touchedIds: new Set([itemId]) });
                return;
            }

            if (shouldUploadPrivateExpenses()) {
                unmarkExpensesDeleted([itemId]);
                clearPendingCloudDeleteIds([itemId]);
                saveExpenses(records, { touchedIds: new Set([itemId]) });
            } else {
                updatedItem.cloudSynced = Boolean(prevItem?.cloudSynced && prevItem?.cloudId);
                records[idx] = updatedItem;
                localStorage.setItem(SK.expenses, JSON.stringify(records));
            }
        }

        function commitActualItemUpdate(records, idx, prev, item, logDetail, skipListRerender = false) {
            const diff = formatExpenseDiffSummary(prev, item);
            if (!diff) {
                updateCalculations(skipListRerender);
                return false;
            }
            const operator = getCurrentOperatorName(item.payer);
            if (!item.createdBy) item.createdBy = prev.createdBy || item.payer || operator;
            item.updatedBy = operator;
            item.updatedAt = new Date().toISOString();
            item.lastDiffSummary = diff;
            records[idx] = item;
            handleItemMutationSync(records, idx, prev, item);
            recordLocalVaultMutation('update', item, logDetail, prev, operator);
            updateCalculations(skipListRerender);
            return true;
        }

        function mutateExpenseItem(id, mutator, logDetail, skipListRerender = false) {
            const sid = String(id || '').trim();
            if (!sid) return false;
            if (editingExpenseIds.has(sid)) {
                const draft = getEditingDraftItem(sid);
                if (!draft) return false;
                const prevDraft = cloneExpenseSnapshot(draft);
                if (mutator(draft, prevDraft) === false) return false;
                const realItem = getExpenses().find(x => String(x.id) === sid);
                if (realItem && formatExpenseDiffSummary(realItem, draft)) {
                    dirtyEditingExpenseIds.add(sid);
                } else {
                    dirtyEditingExpenseIds.delete(sid);
                }
                if (!skipListRerender) {
                    updateCalculations(false);
                }
                return true;
            }

            const records = getExpenses();
            const idx = records.findIndex(x => String(x.id) === sid);
            const item = idx >= 0 ? records[idx] : null;
            if (!item) return false;
            const prev = cloneExpenseSnapshot(item);
            if (mutator(item, prev) === false) return false;
            const detail = typeof logDetail === 'function' ? logDetail(prev, item) : logDetail;
            return commitActualItemUpdate(records, idx, prev, item, detail, skipListRerender);
        }

        function setItemCategory(id, cat) {
            mutateExpenseItem(id, item => {
                if (String(item.category || '') === String(cat || '')) return false;
                item.category = cat;
            }, prev => `類別：${prev.category} ➔ ${cat}`);
        }

        function updateItemMemberShare(id, member, val) {
            const num = parseFloat(val);
            if (isNaN(num) || num <= 0) return updateCalculations(false);
            const nextVal = Number(num.toFixed(2));
            mutateExpenseItem(id, item => {
                const splitWith = normalizeSplitWith(item);
                const shares = getItemMemberShares(item);
                if (Number(shares[member]) === nextVal) { updateCalculations(false); return false; }
                shares[member] = nextVal;
                item.splitWith = splitWith;
                item.splitShares = shares;
                item.expType = resolveExpenseType(item);
            }, (_, item) => `份數：${formatSplitSummary(item.splitWith, item.splitShares)}`);
        }

        function resetItemMemberShares(id) {
            const changed = mutateExpenseItem(id, item => {
                const splitWith = normalizeSplitWith(item), shares = {};
                splitWith.forEach(m => { shares[m] = getMemberDefaultShare(m); });
                item.splitWith = splitWith;
                item.splitShares = shares;
                item.expType = resolveExpenseType(item);
            }, (_, item) => `重設預設份數：${formatSplitSummary(item.splitWith, item.splitShares)}`);
            if (changed) showCopyToast(`<i class="fas fa-undo text-primary me-1"></i> 已重設為預設份數`, 1600);
        }

        function toggleItemSplitMember(id, m) {
            mutateExpenseItem(id, item => {
                let cur = normalizeSplitWith(item);
                if (cur.includes(m)) {
                    if (cur.length <= 1) {
                        showCopyToast(`<i class="fas fa-info-circle text-warning me-1"></i> 至少需保留 1 位分攤成員`, 1500);
                        return false;
                    }
                    cur = cur.filter(x => x !== m);
                } else {
                    cur = [...ALL_MEMBERS.filter(x => cur.includes(x) || x === m), ...cur.filter(x => !ALL_MEMBERS.includes(x))];
                }
                const shares = {};
                cur.forEach(x => { shares[x] = getMemberDefaultShare(x); });
                item.splitWith = cur;
                item.splitShares = shares;
                item.expType = resolveExpenseType(item);
            }, (_, item) => `分攤：${formatSplitSummary(item.splitWith, item.splitShares)}`);
        }

        function updateItemField(id, field, val) {
            const skipRerender = field === 'amount' || field === 'name';
            mutateExpenseItem(id, item => {
                if (field === 'amount') {
                    const n = parseFloat(val);
                    if (isNaN(n) || n < 0 || Number(item.amount || 0) === n) {
                        if (!editingExpenseIds.has(String(id || '').trim())) updateCalculations(true);
                        return false;
                    }
                    item.amount = n;
                } else if (field === 'dayLabel') {
                    if (String(item.dayLabel || '') === String(val || '')) return false;
                    item.dayLabel = val;
                    item.date = dayMetaList.find(d => d.dayLabel === val)?.date || item.date;
                } else if (field === 'name') {
                    const cleanName = String(val || '').trim() || item.category || '消費';
                    if (String(item.name || '').trim() === cleanName) {
                        if (!editingExpenseIds.has(String(id || '').trim())) updateCalculations(true);
                        return false;
                    }
                    item.name = cleanName;
                } else if (field === 'rate100ToBase') {
                    const r = parseFloat(val);
                    if (isNaN(r) || r <= 0 || Number(item.rate100ToBase || 0) === r) {
                        if (!editingExpenseIds.has(String(id || '').trim())) updateCalculations(true);
                        return false;
                    }
                    item.rate100ToBase = Number(r.toFixed(4));
                } else if (field === 'currency') {
                    const nextCurr = String(val || '').trim().toUpperCase();
                    if (!nextCurr || String(item.currency || '') === nextCurr) return false;
                    item.currency = nextCurr;
                    if (nextCurr === BASE_CURR) {
                        delete item.rate100ToBase;
                    } else if (HAS_FOREIGN_CURR && nextCurr === FOREIGN_CURR) {
                        const curR = parseFloat(document.getElementById('rateForeign100')?.value) || DEFAULT_RATE;
                        if (curR > 0) item.rate100ToBase = Number(curR.toFixed(4));
                    }
                } else {
                    if (String(item[field] || '') === String(val || '')) return false;
                    item[field] = val;
                    if (field === 'payer') {
                        item.expType = resolveExpenseType(item);
                    }
                }
            }, `修改 ${field}`, skipRerender);
        }

        function removeExpense(id) {
            const targetId = String(id || '').trim();
            const records = getExpenses(), idx = records.findIndex(x => String(x.id) === targetId), target = idx >= 0 ? records[idx] : null;
            if (!target) return;

            const delIso = new Date().toISOString();
            const wasLocalOnlyPrivate = isLocalOnlyPrivateExpense(target) && !getPendingCloudDeleteIds().has(targetId);
            const snapshotItem = cloneExpenseSnapshot(target);

            discardExpenseEditDraft(targetId);

            localStorage.setItem(SK.expenses, JSON.stringify(records.filter(x => String(x.id) !== targetId)));
            updateCalculations();

            const timerId = setTimeout(() => {
                commitPendingDeleteById(targetId);
            }, PENDING_DELETE_DELAY_MS);

            pendingDeleteBuffer.push({
                item: snapshotItem,
                index: idx,
                delIso,
                wasLocalOnlyPrivate,
                timerId
            });

            updateDeleteToastBanner();
        }

        const expandedEditMoreFieldsIds = new Set();
        const expandedEditShareIds = new Set();

        function toggleEditMoreFields(id) {
            const sid = String(id || '').trim();
            if (!sid) return;
            if (expandedEditMoreFieldsIds.has(sid)) {
                expandedEditMoreFieldsIds.delete(sid);
            } else {
                expandedEditMoreFieldsIds.add(sid);
            }
            updateCalculations(false);
        }

        function toggleEditShareAdjust(id) {
            const sid = String(id || '').trim();
            if (!sid) return;
            if (expandedEditShareIds.has(sid)) {
                expandedEditShareIds.delete(sid);
            } else {
                expandedEditShareIds.add(sid);
            }
            updateCalculations(false);
        }

        function finishExpenseEdit(id) {
            const sid = String(id || '').trim();
            const draft = editingDraftSnapshots.get(sid);

            const cardEl = Array.from(document.querySelectorAll('.expense-item-card')).find(el => el.dataset.itemId === sid) || null;
            if (draft && cardEl) {
                const nameInp = cardEl.querySelector('[data-exp-change="field"][data-field="name"]');
                if (nameInp) {
                    const cleanName = String(nameInp.value || '').trim() || draft.category || '消費';
                    draft.name = cleanName;
                }
                const amtInp = cardEl.querySelector('[data-exp-change="field"][data-field="amount"]');
                if (amtInp) {
                    const n = parseFloat(amtInp.value);
                    if (!isNaN(n) && n >= 0) draft.amount = n;
                }
                const rateInp = cardEl.querySelector('[data-exp-change="field"][data-field="rate100ToBase"]');
                if (rateInp) {
                    const r = parseFloat(rateInp.value);
                    if (!isNaN(r) && r > 0) draft.rate100ToBase = Number(r.toFixed(4));
                }
            }

            const records = getExpenses();
            const idx = records.findIndex(x => String(x.id) === sid);
            const prevItem = idx >= 0 ? cloneExpenseSnapshot(records[idx]) : null;
            const nextItem = draft ? cloneExpenseSnapshot(draft) : prevItem;

            discardExpenseEditDraft(sid);

            if (!prevItem || !nextItem) {
                updateCalculations(false);
                return;
            }

            expandedDayGroups.add(nextItem.dayLabel);
            expandedLedgerCategories.clear();
            expandedLedgerCategories.add(nextItem.category || '其他');

            const diff = formatExpenseDiffSummary(prevItem, nextItem);
            if (!diff) {
                updateCalculations(false);
                showCopyToast(`<i class="fas fa-check-circle text-secondary me-1"></i> 內容無變更，已收合`, 1600);
                return;
            }

            const didSave = commitActualItemUpdate(records, idx, prevItem, nextItem, `儲存修改：${diff}`, false);
            if (!didSave) return;

            if (nextItem.detachedFromCloud === true) {
                showCopyToast(`<i class="fas fa-lock text-secondary me-1"></i> 已儲存為僅本機（需整批覆蓋上傳才會上載）`, 2200);
            } else if (isLocalOnlyPrivateExpense(nextItem) && !shouldUploadPrivateExpenses()) {
                showCopyToast(`<i class="fas fa-lock text-secondary me-1"></i> 已儲存為僅本機個人帳`, 1800);
            } else {
                showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已儲存並排入同步`, 1800);
            }
        }

        function renderExpenseCardHtml(rawItem, rate100, isOrphan = false) {
            const itemIdStr = String(rawItem.id || '').trim();
            const isEditing = editingExpenseIds.has(itemIdStr);
            const item = (isEditing && editingDraftSnapshots.has(itemIdStr)) ? editingDraftSnapshots.get(itemIdStr) : rawItem;
            const amt = Number(item.amount || 0);
            const itemCurr = String(item.currency || BASE_CURR).trim().toUpperCase();
            const isBaseCurrItem = itemCurr === BASE_CURR;
            const isActiveForeignItem = HAS_FOREIGN_CURR && itemCurr === FOREIGN_CURR;
            const isFrozenForeignItem = !isBaseCurrItem && !isActiveForeignItem;
            const effRate = getEffectiveItemRate100(item, rate100);
            const baseVal = convertItemToBase(item, rate100);
            const origText = formatItemCurrencyAmount(itemCurr, amt);
            const equivText = !isBaseCurrItem
                ? (effRate !== null ? `${BASE_CURR} ${BASE_SYM}${baseVal.toFixed(1)}` : `未設 ${itemCurr} 匯率`)
                : '';
            const splitWith = normalizeSplitWith(item);
            const shareMap = getItemMemberShares(item);
            const splitText = formatSplitSummary(splitWith, shareMap);

            let editPanelHtml = '';
            if (isEditing) {
                const isMoreOpen = expandedEditMoreFieldsIds.has(itemIdStr);
                const hasCustomShares = splitWith.some(m => (shareMap[m] ?? getMemberDefaultShare(m)) !== 1);
                const isShareOpen = expandedEditShareIds.has(itemIdStr) || hasCustomShares;

                const dayOpts = (isOrphan ? `<option value="${escapeHtmlAttr(item.dayLabel)}" selected>${escapeHtmlAttr(item.dayLabel)} (行程外)</option>` : '') +
                    dayMetaList.map(d => `<option value="${escapeHtmlAttr(d.dayLabel)}" ${item.dayLabel === d.dayLabel ? 'selected' : ''}>${escapeHtmlAttr(d.dayLabel)} (${escapeHtmlAttr(d.date)})</option>`).join('');
                const payers = item.payer && !ALL_MEMBERS.includes(item.payer) ? [...ALL_MEMBERS, item.payer] : ALL_MEMBERS;
                const payerOpts = payers.map(m => `<option value="${escapeHtmlAttr(m)}" ${item.payer === m ? 'selected' : ''}>${escapeHtmlAttr(m)}</option>`).join('');
                const catBtns = DEFAULT_CATEGORIES.map(c => `<button type="button" class="category-toggle-btn ${(item.category || DEFAULT_CATEGORIES[0]) === c ? 'active' : ''}" data-exp-action="set-cat" data-category="${escapeHtmlAttr(c)}">${escapeHtmlAttr(c)}</button>`).join('');
                const members = [...ALL_MEMBERS, ...splitWith.filter(m => !ALL_MEMBERS.includes(m))];
                const splitBtns = members.map(m => `<button type="button" class="split-member-btn ${splitWith.includes(m) ? 'active' : ''}" data-exp-action="toggle-member" data-member="${escapeHtmlAttr(m)}">${escapeHtmlAttr(m)}</button>`).join('');
                const shareInputs = splitWith.map(m => {
                    const v = shareMap[m] ?? getMemberDefaultShare(m);
                    return `<div class="share-adjust-chip">
                        <span class="fw-semibold text-truncate">${escapeHtmlAttr(m)}</span>
                        <input type="number" min="0.5" step="0.5" class="form-control form-control-sm text-end fw-bold text-primary px-1 py-0" style="width:52px;height:22px;font-size:0.76rem;" value="${v}" data-exp-change="share" data-member="${escapeHtmlAttr(m)}">
                    </div>`;
                }).join('');
                const currOptsList = [];
                if (isFrozenForeignItem) currOptsList.push(itemCurr);
                if (HAS_FOREIGN_CURR && !currOptsList.includes(FOREIGN_CURR)) currOptsList.push(FOREIGN_CURR);
                if (!currOptsList.includes(BASE_CURR)) currOptsList.push(BASE_CURR);
                const currSel = currOptsList.length > 1
                    ? `<select class="inline-select fw-bold flex-shrink-0" style="width:auto;" data-exp-change="field" data-field="currency">${currOptsList.map(c => `<option value="${escapeHtmlAttr(c)}" ${itemCurr === c ? 'selected' : ''}>${escapeHtmlAttr(c)}</option>`).join('')}</select>`
                    : `<span class="curr-readonly-badge">${escapeHtmlAttr(currOptsList[0])}</span>`;
                const frozenRateRowHtml = isFrozenForeignItem
                    ? `<div class="mb-2">
                        <label class="form-label small text-muted mb-1">歷史凍結匯率（100 ${escapeHtmlAttr(itemCurr)} = 多少 ${escapeHtmlAttr(BASE_CURR)}）</label>
                        <div class="input-group input-group-sm">
                            <span class="input-group-text">100 ${escapeHtmlAttr(itemCurr)} =</span>
                            <input type="number" inputmode="decimal" step="0.01" class="form-control fw-bold text-primary" value="${effRate !== null ? effRate : ''}" placeholder="輸入當時匯率" data-exp-change="field" data-field="rate100ToBase">
                            <span class="input-group-text">${escapeHtmlAttr(BASE_CURR)}</span>
                        </div>
                    </div>`
                    : '';
                const hasCloudIdentity = Boolean(item && (item.cloudSynced === true || item.cloudId));
                const isDetachedLocal = Boolean(rawItem?.detachedFromCloud === true || item?.detachedFromCloud === true);
                const hasCloudId = Boolean(rawItem?.cloudId || item?.cloudId);
                const detachedNoticeHtml = isDetachedLocal
                    ? `<div class="app-callout is-warning is-compact mb-2">
                        <span class="app-callout-icon"><i class="fas fa-lock"></i></span>
                        <div class="app-callout-body">此帳目已被鎖定為「僅本機」紀錄。如需同步至雲端請重新記帳。</div>
                       </div>`
                    : '';
                const noCloudIdNoticeHtml = (!isDetachedLocal && !hasCloudId && isPurePrivateExpense(item))
                ? `<div class="app-callout is-compact mb-2">
                <span class="app-callout-icon"><i class="fas fa-laptop"></i></span>
                <div class="app-callout-body">此帳目現時僅儲存於本機。如需上載至雲端，請開啟「個人帳同步」。</div>
                </div>`
                : '';
                const cloudSoloNoticeHtml = (!isDetachedLocal && hasCloudIdentity && isPurePrivateExpense(item))
                    ? `<div class="app-callout is-compact mb-2">
                        <span class="app-callout-icon"><i class="fas fa-cloud"></i></span>
                        <div class="app-callout-body">此帳單為雲端紀錄。如需變更為「僅本機」，請重新記帳。</div>
                       </div>`
                    : '';
                const privateToPublicNoticeHtml = (isLocalOnlyPrivateExpense(rawItem) && rawItem.detachedFromCloud !== true && !isPurePrivateExpense(item))
                    ? `<div class="app-callout is-warning is-compact mb-2">
                        <span class="app-callout-icon"><i class="fas fa-exclamation-triangle"></i></span>
                        <div class="app-callout-body">此變更將同步至雲端，之後<span style="color: #dc2626; text-decoration: underline double; font-weight: 600;">無法</span>恢復為「僅本機」。</div>
                       </div>`
                    : '';

                editPanelHtml = `
                    <div class="expense-edit-panel">
                        ${detachedNoticeHtml}
                        ${noCloudIdNoticeHtml}
                        ${cloudSoloNoticeHtml}
                        ${privateToPublicNoticeHtml}
                        <div class="row g-2 mb-2">
                            <div class="col-5" style="min-width:0;">
                                <label class="form-label small text-muted mb-1">消費項目</label>
                                <input type="text" class="inline-input fw-bold" value="${escapeHtmlAttr(item.name)}" data-exp-change="field" data-field="name">
                            </div>
                            <div class="col-7" style="min-width:0;">
                                <label class="form-label small text-muted mb-1">幣別與金額</label>
                                <div class="curr-amount-group">
                                    ${currSel}
                                    <input type="number" inputmode="decimal" class="inline-input fw-bold text-end" style="min-width:0;flex:1 1 auto;" value="${amt}" step="0.01" data-exp-change="field" data-field="amount">
                                </div>
                            </div>
                        </div>
                        ${frozenRateRowHtml}
                        <div class="mt-2">
                            <div class="d-flex justify-content-between align-items-center mb-1 gap-2">
                              <label class="form-label small text-muted mb-0">分攤成員</label>
                                <button type="button" class="weight-toggle-link" data-exp-action="toggle-share"><i class="fas fa-sliders-h"></i><span>${isShareOpen ? '收合權重' : '自訂權重'}</span></button>
                            </div>
                            <div class="split-members-group">${splitBtns}</div>
                            ${isShareOpen ? `<div class="share-adjust-panel">
                                <div class="d-flex justify-content-between align-items-center mb-1">
                                    <span class="small text-muted fw-semibold" style="font-size:0.74rem;">調整每人分攤份數</span>
                                    <button type="button" class="split-quick-pill" data-exp-action="reset-share"><i class="fas fa-undo me-1"></i>重設為預設</button>
                                </div>
                                <div class="d-grid gap-1" style="grid-template-columns: repeat(2, minmax(0, 1fr));">${shareInputs}</div>
                            </div>` : ''}
                        </div>
                        <div>
                            <button type="button" class="more-fields-btn" data-exp-action="toggle-more">
                                <i class="fas ${isMoreOpen ? 'fa-chevron-up' : 'fa-chevron-down'}"></i>
                                <span>更多欄位（日期／付款人／類別）</span>
                            </button>
                            ${isMoreOpen ? `<div class="more-fields-body">
                                <div class="row g-2 mb-2">
                                    <div class="col-6" style="min-width:0;">
                                        <label class="form-label small text-muted mb-1">日期天數</label>
                                        <select class="inline-select w-100" data-exp-change="field" data-field="dayLabel">${dayOpts}</select>
                                    </div>
                                    <div class="col-6" style="min-width:0;">
                                        <label class="form-label small text-muted mb-1">付款人</label>
                                        <select class="inline-select w-100 fw-bold text-primary" data-exp-change="field" data-field="payer">${payerOpts}</select>
                                    </div>
                                </div>
                                <div>
                                    <label class="form-label small text-muted mb-1">消費類別</label>
                                    <div class="category-toggle-group">${catBtns}</div>
                                </div>
                            </div>` : ''}
                        </div>
                        <div class="edit-footer-actions">
                            <button type="button" class="btn-save-wide" data-exp-action="finish-edit"><i class="fas fa-check"></i>儲存修改</button>
                            <button type="button" class="btn-del-compact" data-exp-action="remove" title="2 秒後正式刪除（含雲端）"><i class="fas fa-trash-alt"></i>刪除</button>
                        </div>
                    </div>`;
            }

            const creatorName = String(item.createdBy || '').trim();
            const editorName = String(item.updatedBy || '').trim();
            const diffText = String(item.lastDiffSummary || '').trim();
            const wasEdited = Boolean(diffText);
            const privateTagHtml = isLocalOnlyPrivateExpense(item)
                ? `<span class="soft-meta-tag is-private" title="個人帳僅留在本機，不上傳雲端"><i class="fas fa-lock"></i>僅本機</span>`
                : '';
            const payerName = String(item.payer || '').trim();
            const isAdvancePayment = splitWith.length > 0 && !splitWith.includes(payerName);
            const advanceTargetsText = splitWith.join('、');
            const advanceBadgeHtml = isAdvancePayment
                ? `<span class="soft-meta-tag is-advance" title="${escapeHtmlAttr(payerName)} 代 ${escapeHtmlAttr(advanceTargetsText)} 付款，並計入最終分帳"><i class="fas fa-hand-holding-dollar"></i>代墊</span>`
                : '';
            const createdBadgeHtml = creatorName
                ? `<span class="soft-meta-tag" title="由 ${escapeHtmlAttr(creatorName)} 成立">${escapeHtmlAttr(creatorName)} 成立</span>`
                : '';
            const updateTitleTip = diffText ? `最近變更：${diffText}` : (editorName ? `最後由 ${editorName} 更新` : '此項目曾被修改');
            const updatedBadgeHtml = wasEdited
                ? `<span class="soft-meta-tag is-edited" title="${escapeHtmlAttr(updateTitleTip)}"><i class="fas fa-pen"></i>${editorName ? `${escapeHtmlAttr(editorName)} 最近修改` : '最近更新'}</span>`
                : '';
            const frozenCurrBadgeHtml = isFrozenForeignItem
                ? `<span class="soft-meta-tag is-private" title="${effRate !== null ? `已凍結歷史匯率：100 ${itemCurr} = ${effRate} ${BASE_CURR}` : `已停用幣別（${itemCurr}），請點編輯補填當時匯率`}"><i class="fas fa-snowflake"></i>${escapeHtmlAttr(itemCurr)}${effRate !== null ? ` · 100:${effRate}` : ' (未設匯率)'}</span>`
                : '';

            const pureSplitNames = splitWith.some(m => (shareMap[m] ?? getMemberDefaultShare(m)) !== 1)
                ? splitWith.map(m => `${m}×${formatShareNumber(shareMap[m] ?? getMemberDefaultShare(m))}`).join(', ')
                : splitWith.join(', ');

            return `
                <div class="expense-item-card" data-item-id="${escapeHtmlAttr(itemIdStr)}">
                    <div class="expense-row-main">
                        <div class="expense-left-col">
                            <div class="expense-summary-title">${escapeHtmlAttr(item.name)}</div>
                            <div class="expense-summary-line"><strong>${escapeHtmlAttr(item.payer)}</strong> 付款</div>
                            <div class="expense-summary-line expense-summary-split">分攤：${escapeHtmlAttr(pureSplitNames)}</div>
                        </div>
                        <div class="expense-right-col">
                            <span class="expense-amount-main">${origText}</span>
                            ${equivText ? `<span class="expense-amount-hkd">≈ ${equivText}</span>` : ''}
                        </div>
                    </div>
                    <div class="expense-card-footer">
                        <div class="expense-footer-tags">${frozenCurrBadgeHtml}${advanceBadgeHtml}${privateTagHtml}${createdBadgeHtml}${updatedBadgeHtml}</div>
                        <button type="button" class="expense-card-edit-btn ${isEditing ? 'is-active' : ''}" data-exp-action="toggle-edit" title="${isEditing ? '收合編輯' : '編輯開支'}"><i class="fas ${isEditing ? 'fa-chevron-up' : 'fa-pen-to-square'}"></i>${isEditing ? '收合' : '編輯'}</button>
                    </div>
                    ${editPanelHtml}
                </div>`;
        }

        function toggleDayGroup(dayLabel) {
            if (expandedDayGroups.has(dayLabel)) expandedDayGroups.delete(dayLabel);
            else expandedDayGroups.add(dayLabel);
            updateCalculations(false);
        }

        function setAllDayGroupsExpanded(expand) {
            expandedLedgerCategories.clear();
            if (expand) {
                getDynamicCategoryOrder(getExpenses()).forEach(cat => expandedLedgerCategories.add(cat));
            }
            updateCalculations(false);
        }

        let dayTileOpenedLedgerDay = null;

        function syncLedgerDayChipsUI() {
            const ledgerOpen = isZoneExpanded('ledger');
            const curDay = ledgerOpen ? (document.getElementById('filterDaySelect')?.value || 'ALL') : null;
            document.querySelectorAll('#ledgerDayChipStrip .ledger-day-chip').forEach(btn => {
                btn.classList.toggle('active', Boolean(curDay) && btn.dataset.day === curDay);
            });
        }

        function selectLedgerDayChip(dayVal) {
            const targetDay = String(dayVal || 'ALL');
            const sel = document.getElementById('filterDaySelect');
            const wasOpen = isZoneExpanded('ledger');
            const prevDay = sel?.value || 'ALL';

            if (targetDay === 'ALL') {
                if (wasOpen && prevDay === 'ALL') {
                    // 展開且已在「全部」時再按一次「全部」：收合整個流水帳
                    dayTileOpenedLedgerDay = null;
                    if (expandedGroupsBeforeSingleDay !== null) {
                        expandedDayGroups.clear();
                        expandedGroupsBeforeSingleDay.forEach(g => expandedDayGroups.add(g));
                        expandedGroupsBeforeSingleDay = null;
                    }
                    toggleZoneAccordion('ledger', false);
                    updateCalculations(false);
                    syncLedgerDayChipsUI();
                    return;
                }
                dayTileOpenedLedgerDay = null;
                if (sel) sel.value = 'ALL';
                if (!wasOpen) {
                    toggleZoneAccordion('ledger', true);
                }
                onFilterChange();
                syncLedgerDayChipsUI();
                return;
            }

            if (wasOpen && prevDay === targetDay) {
                // 再點一次同一天：收合整個流水帳並切回全部
                dayTileOpenedLedgerDay = null;
                if (sel) sel.value = 'ALL';
                if (expandedGroupsBeforeSingleDay !== null) {
                    expandedDayGroups.clear();
                    expandedGroupsBeforeSingleDay.forEach(g => expandedDayGroups.add(g));
                    expandedGroupsBeforeSingleDay = null;
                }
                toggleZoneAccordion('ledger', false);
                updateCalculations(false);
                syncLedgerDayChipsUI();
                return;
            }

            // 收合狀態或切換到不同天：展開流水帳、篩選該天並展開當天資料
            dayTileOpenedLedgerDay = targetDay;
            if (sel) sel.value = targetDay;
            if (!wasOpen) {
                toggleZoneAccordion('ledger', true);
            }
            onFilterChange();
            syncLedgerDayChipsUI();
        }

        let expandedGroupsBeforeSingleDay = null;
        function onFilterChange() {
            const d = document.getElementById('filterDaySelect')?.value || 'ALL';
            document.querySelectorAll('#ledgerDayChipStrip .ledger-day-chip').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.day === d);
            });
            if (d && d !== 'ALL') {
                if (expandedGroupsBeforeSingleDay === null) {
                    expandedGroupsBeforeSingleDay = new Set(expandedDayGroups);
                }
                expandedDayGroups.clear();
                expandedDayGroups.add(d);
            } else if (expandedGroupsBeforeSingleDay !== null) {
                expandedDayGroups.clear();
                expandedGroupsBeforeSingleDay.forEach(g => expandedDayGroups.add(g));
                expandedGroupsBeforeSingleDay = null;
            }
            updateCalculations();
        }

        function setOverviewMode(mode) {
            overviewMode = mode;
            document.querySelectorAll('#overviewModeToggle .overview-seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
            document.getElementById('overviewMemberWrap').style.display = mode === 'personal' ? 'inline-flex' : 'none';
            updateCalculations(true);
        }
        let categoryBreakdownExpanded = false;
        function toggleCategoryBreakdown() {
            categoryBreakdownExpanded = !categoryBreakdownExpanded;
            const body = document.getElementById('categoryBreakdownBody');
            const btn = document.getElementById('categoryBreakdownToggleBtn');
            const hint = document.getElementById('categoryBreakdownHint');
            const chev = document.getElementById('categoryBreakdownChevron');
            if (body) body.classList.toggle('open', categoryBreakdownExpanded);
            if (btn) btn.setAttribute('aria-expanded', String(categoryBreakdownExpanded));
            if (hint) hint.textContent = categoryBreakdownExpanded ? '收合' : '展開';
            if (chev) chev.style.transform = categoryBreakdownExpanded ? 'rotate(180deg)' : 'rotate(0deg)';
        }
        function setOverviewMember(m) { overviewMember = m; updateCalculations(true); }

        function updateCalculations(skipListRerender = false) {
            const rate100 = HAS_FOREIGN_CURR ? (parseFloat(document.getElementById('rateForeign100')?.value) || DEFAULT_RATE) : 100;
            if (HAS_FOREIGN_CURR && !isApplyingCloudData) localStorage.setItem(SK.rate, rate100.toFixed(2));

            const records = getExpenses();
            const countPill = document.getElementById('ledgerHeaderCountPill');
            if (countPill) countPill.textContent = `${records.length} 筆`;
            const dayChipStripEl = document.getElementById('ledgerDayChipStrip');
            if (dayChipStripEl && typeof dayMetaList !== 'undefined') {
                dayMetaList.forEach(d => {
                    const btn = dayChipStripEl.querySelector(`.ledger-day-chip[data-day="${CSS.escape(String(d.dayLabel || ''))}"]`);
                    const subEl = btn?.querySelector('.ledger-day-tile-sub');
                    if (subEl) {
                        subEl.textContent = d.date || '';
                    }
                });
            }

            let ovBase = 0, ovForeign = 0, grandTotal = 0;
            const catBaseMap = {};
            DEFAULT_CATEGORIES.forEach(c => { catBaseMap[c] = 0; });
            const members = Array.from(new Set([...ALL_MEMBERS, ...records.flatMap(r => [r.payer, ...normalizeSplitWith(r)]).filter(Boolean)]));
            const paidMap = {}, persMap = {}, grpMap = {}, shareTotalMap = {};
            members.forEach(m => { paidMap[m] = persMap[m] = grpMap[m] = shareTotalMap[m] = 0; });

            records.forEach(item => {
                const amt = Number(item.amount || 0);
                const itemCurr = String(item.currency || BASE_CURR).trim().toUpperCase();
                const baseAmt = convertItemToBase(item, rate100);
                const splitWith = normalizeSplitWith(item), shareMap = getItemMemberShares(item), totalShares = getTotalSharesForList(splitWith, shareMap);
                const isPers = resolveExpenseType(item) === 'personal';
                if (paidMap[item.payer] !== undefined) paidMap[item.payer] += baseAmt;

                if (overviewMode === 'all') {
                    if (itemCurr === BASE_CURR) ovBase += amt;
                    else if (HAS_FOREIGN_CURR && itemCurr === FOREIGN_CURR) ovForeign += amt;
                    grandTotal += baseAmt;
                    const cat = String(item.category || DEFAULT_CATEGORIES[0]).trim() || '其他';
                    catBaseMap[cat] = (catBaseMap[cat] || 0) + baseAmt;
                } else if (overviewMode === 'group' && !isPers) {
                    if (itemCurr === BASE_CURR) ovBase += amt;
                    else if (HAS_FOREIGN_CURR && itemCurr === FOREIGN_CURR) ovForeign += amt;
                    grandTotal += baseAmt;
                    const cat = String(item.category || DEFAULT_CATEGORIES[0]).trim() || '其他';
                    catBaseMap[cat] = (catBaseMap[cat] || 0) + baseAmt;
                }

                splitWith.forEach(m => {
                    const ratio = (shareMap[m] ?? getMemberDefaultShare(m)) / totalShares;
                    const mBase = baseAmt * ratio, mOrig = amt * ratio;
                    if (shareTotalMap[m] !== undefined) {
                        shareTotalMap[m] += mBase;
                        isPers ? (persMap[m] += mBase) : (grpMap[m] += mBase);
                    }
                    if (overviewMode === 'personal' && m === overviewMember) {
                        if (itemCurr === BASE_CURR) ovBase += mOrig;
                        else if (HAS_FOREIGN_CURR && itemCurr === FOREIGN_CURR) ovForeign += mOrig;
                        grandTotal += mBase;
                        const cat = String(item.category || DEFAULT_CATEGORIES[0]).trim() || '其他';
                        catBaseMap[cat] = (catBaseMap[cat] || 0) + mBase;
                    }
                });
            });
            document.getElementById('overviewTotalLabel').textContent = overviewMode === 'all' ? `總開支折合 (${BASE_CURR})` : (overviewMode === 'group' ? `團體總開支折合 (${BASE_CURR})` : `${overviewMember} 個人開支折合 (${BASE_CURR})`);
            document.getElementById('grandTotalBase').textContent = formatBaseAmount(grandTotal, 2);
            document.getElementById('subTotalBase').textContent = `${BASE_SYM}${ovBase.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            if (HAS_FOREIGN_CURR) document.getElementById('subTotalForeign').textContent = formatForeignAmount(ovForeign);

            const pBox = document.getElementById('personalSplitRatioBox');
            const gAvgBox = document.getElementById('groupAvgSplitBox');
            if (pBox) {
                if (overviewMode === 'personal' && overviewMember) {
                    pBox.style.display = 'block';
                    const pOnly = persMap[overviewMember] || 0;
                    const pGrp = grpMap[overviewMember] || 0;
                    const pSum = pOnly + pGrp;
                    const pOnlyPct = pSum > 0 ? Math.round((pOnly / pSum) * 100) : 0;
                    const pGrpPct = pSum > 0 ? (100 - pOnlyPct) : 0;
                    document.getElementById('ovPersonalOnlyAmt').textContent = `${BASE_SYM}${pOnly.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                    document.getElementById('ovPersonalOnlyPct').textContent = `(${pOnlyPct}%)`;
                    document.getElementById('ovPersonalGroupAmt').textContent = `${BASE_SYM}${pGrp.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                    document.getElementById('ovPersonalGroupPct').textContent = `(${pGrpPct}%)`;
                } else {
                    pBox.style.display = 'none';
                }
            }
            if (gAvgBox) {
                if (overviewMode === 'group') {
                    gAvgBox.style.display = 'block';
                    const totalSharesAll = getTotalSharesForList(ALL_MEMBERS, MEMBER_SHARES) || ALL_MEMBERS.length || 1;
                    const avgPerShare = grandTotal / totalSharesAll;
                    document.getElementById('ovGroupAvgPerPersonAmt').textContent = formatBaseAmount(avgPerShare, 2);
                } else {
                    gAvgBox.style.display = 'none';
                }
            }

            const catBox = document.getElementById('categoryBreakdownBox');
            if (catBox) {
                const palette = ['#2563EB', '#0D9488', '#D97706', '#8B5CF6', '#EC4899', '#06B6D4', '#F97316', '#6366F1'];
                const catKeys = Array.from(new Set([...DEFAULT_CATEGORIES, ...Object.keys(catBaseMap)]));
                const totalCatAmt = catKeys.reduce((s, c) => s + (catBaseMap[c] || 0), 0);
                if (totalCatAmt <= 0) {
                    catBox.innerHTML = `<div class="text-muted text-center" style="font-size:0.75rem;">尚無類別支出統計</div>`;
                } else {
                    const barHtml = catKeys.map((c, idx) => {
                        const v = catBaseMap[c] || 0;
                        if (v <= 0) return '';
                        const w = Math.max(2, (v / totalCatAmt) * 100);
                        return `<div style="width:${w.toFixed(2)}%;background:${palette[idx % palette.length]};" title="${escapeHtmlAttr(c)}: ${formatBaseAmount(v, 1)}"></div>`;
                    }).join('');
                    const pillsHtml = catKeys.map((c, idx) => {
                        const v = catBaseMap[c] || 0;
                        const pct = totalCatAmt > 0 ? Math.round((v / totalCatAmt) * 100) : 0;
                        return `<div class="category-stat-pill">
                            <span class="category-stat-left"><span class="category-dot" style="background:${palette[idx % palette.length]};"></span><span class="text-truncate">${escapeHtmlAttr(c)}</span></span>
                            <span class="category-stat-right"><span class="category-stat-amt">${formatBaseShort(v)}</span><span class="category-stat-pct">${pct}%</span></span>
                        </div>`;
                    }).join('');
                    const isOpen = categoryBreakdownExpanded;
                    catBox.innerHTML = `
                        <button type="button" class="category-breakdown-toggle" id="categoryBreakdownToggleBtn" aria-expanded="${isOpen}" onclick="toggleCategoryBreakdown()">
                            <span><i class="fas fa-chart-pie me-1 text-primary"></i>類別佔比分布</span>
                            <span class="category-breakdown-status">
                                <span>${BASE_CURR}</span>
                                <span id="categoryBreakdownHint">${isOpen ? '收合' : '展開'}</span>
                                <i class="fas fa-chevron-down collapse-chevron" id="categoryBreakdownChevron" style="transform:${isOpen ? 'rotate(180deg)' : 'rotate(0deg)'};"></i>
                            </span>
                        </button>
                        <div class="category-breakdown-body ${isOpen ? 'open' : ''}" id="categoryBreakdownBody">
                            <div class="category-stacked-bar">${barHtml}</div>
                            <div class="category-breakdown-grid">${pillsHtml}</div>
                        </div>`;
                }
            }

            if (!skipListRerender) {
                const fDay = document.getElementById('filterDaySelect')?.value || 'ALL';
                const fPayer = document.getElementById('filterPayerSelect')?.value || 'ALL';
                const fType = document.getElementById('filterTypeSelect')?.value || 'ALL';
                const filtered = records.filter(i => (fDay === 'ALL' || i.dayLabel === fDay) && (fPayer === 'ALL' || i.payer === fPayer) && (fType === 'ALL' || i.expType === fType));
                const listEl = document.getElementById('historyCardList');

                if (!filtered.length) {
                    listEl.innerHTML = `<div class="text-center text-muted py-4 bg-light rounded-3 border">尚無符合篩選條件的開支紀錄</div>`;
                } else {
                    const knownDays = new Set(dayMetaList.map(d => d.dayLabel));
                    const order = getDynamicCategoryOrder(filtered);
                    const totalFilteredBase = filtered.reduce((s, x) => s + convertItemToBase(x, rate100), 0);

                    const dayMeta = fDay === 'ALL' ? null : dayMetaList.find(d => d.dayLabel === fDay);
                    const dayTitleText = fDay === 'ALL'
                        ? '全程總結'
                        : `${fDay}${dayMeta?.date ? ` · ${dayMeta.date}` : ''}`;
                    const summaryBannerHtml = `
                        <div class="ledger-day-summary-banner">
                            <div class="ledger-day-summary-left">
                                <span class="ledger-day-summary-label">${escapeHtmlAttr(dayTitleText)}</span>
                                <span class="ledger-day-summary-sub">共 ${filtered.length} 筆 · ${BASE_CURR}</span>
                            </div>
                            <span class="ledger-day-summary-amount">${formatBaseDayTotal(totalFilteredBase)}</span>
                        </div>`;

                    const html = summaryBannerHtml + order.map(cat => {
                        const catItems = filtered.filter(i => (i.category || '其他') === cat);
                        if (!catItems.length) return '';

                        const catSum = catItems.reduce((s, x) => s + convertItemToBase(x, rate100), 0);
                        const pct = totalFilteredBase > 0 ? Math.round((catSum / totalFilteredBase) * 100) : 0;
                        const dotColor = getCategoryAccentColor(cat);
                        const isOpen = expandedLedgerCategories.has(cat);
                        const escCat = escapeHtmlAttr(cat);

                        const cardsHtml = isOpen
                            ? catItems.map(item => {
                                const isOrphan = !knownDays.has(item.dayLabel);
                                const card = renderSwipableExpenseCard(item, rate100, isOrphan);
                                if (fDay === 'ALL') {
                                    return `<div class="cat-item-with-date">
                                        <span class="cat-item-date-pill">${escapeHtmlAttr(item.dayLabel)} · ${escapeHtmlAttr(item.date || '')}</span>
                                        ${card}
                                    </div>`;
                                }
                                return card;
                            }).join('')
                            : '';

                        return `<div class="cat-stream-group ${isOpen ? 'is-open' : ''}">
                            <button type="button" class="cat-stream-header" aria-expanded="${isOpen}" onclick="toggleLedgerCategory('${escCat}')">
                                <div class="cat-stream-left">
                                    ${renderCategoryBadgeHtml(cat, dotColor)}
                                    <div class="cat-stream-title-wrap">
                                        <span class="cat-stream-name">${escCat}</span>
                                        <span class="cat-stream-meta">${catItems.length} 筆 · ${pct}%</span>
                                    </div>
                                </div>
                                <div class="cat-stream-right">
                                    <span class="cat-stream-total num-tabular">${formatBaseDayTotal(catSum)}</span>
                                    <i class="fas fa-chevron-down collapse-chevron cat-stream-chevron"></i>
                                </div>
                            </button>
                            <div class="cat-stream-mini-bar">
                                <div style="width:${Math.max(2, pct)}%;background:${dotColor};"></div>
                            </div>
                            ${isOpen ? `<div class="cat-stream-body">${cardsHtml}</div>` : ''}
                        </div>`;
                    }).filter(Boolean).join('');

                    listEl.innerHTML = html;
                    if (activeSwipedCardId && !listEl.querySelector(`.swipe-card-container[data-swipe-id="${CSS.escape(String(activeSwipedCardId))}"]`)) {
                        activeSwipedCardId = null;
                    }
                }
            }

            const settleEl = document.getElementById('settlementSummary');
            if (!records.length) {
                settleEl.innerHTML = `<div class="text-center text-muted small py-3">尚無開支紀錄，新增消費後將自動計算分帳明細。</div>`;
                return;
            }

            const creditors = [], debtors = [];
            const cardsHtml = members.map(m => {
                const paid = paidMap[m], share = shareTotalMap[m], net = paid - share;
                if (net > 0.05) creditors.push({ name: m, amount: net });
                else if (net < -0.05) debtors.push({ name: m, amount: -net });
                const pill = net > 0.05 ? `<span class="net-status-pill is-receive">應收 +${BASE_SYM}${net.toFixed(1)}</span>` : (net < -0.05 ? `<span class="net-status-pill is-owe">應付 -${BASE_SYM}${Math.abs(net).toFixed(1)}</span>` : `<span class="net-status-pill is-settled">已結清</span>`);
                return `<div class="member-balance-card">
                    <div class="member-balance-card-top">
                        <span class="member-name-cell"><span class="member-avatar-dot ${getMemberAvatarClass(m)}">${escapeHtmlAttr(m.charAt(0).toUpperCase())}</span><span class="member-name-text">${escapeHtmlAttr(m)}</span></span>${pill}
                    </div>
                    <div class="member-metrics-grid">
                        <div class="member-metric-box"><span class="member-metric-label">實際已付</span><span class="member-metric-val is-paid num-tabular">${BASE_SYM}${paid.toFixed(1)}</span></div>
                        <div class="member-metric-box"><span class="member-metric-label">應攤總額</span><span class="member-metric-val num-tabular">${BASE_SYM}${share.toFixed(1)}</span></div>
                    </div>
                    <div class="member-sub-breakdown num-tabular"><span class="member-sub-pill"><span>私人消費</span><b>${BASE_SYM}${persMap[m].toFixed(1)}</b></span><span class="member-sub-pill"><span>團體分攤</span><b>${BASE_SYM}${grpMap[m].toFixed(1)}</b></span></div>
                </div>`;
            }).join('');

            const transfers = [];
            creditors.sort((a, b) => b.amount - a.amount); debtors.sort((a, b) => b.amount - a.amount);
            let i = 0, j = 0;
            while (i < debtors.length && j < creditors.length) {
                const amt = Math.min(debtors[i].amount, creditors[j].amount);
                if (amt > 0.05) transfers.push({ from: debtors[i].name, to: creditors[j].name, amt });
                debtors[i].amount -= amt; creditors[j].amount -= amt;
                if (debtors[i].amount <= 0.05) i++;
                if (creditors[j].amount <= 0.05) j++;
            }

            const transferHtml = transfers.length
                ? transfers.map(t => `<div class="transfer-modern-row">
                    <div class="transfer-modern-route">
                        <span class="transfer-person-chip"><span class="member-avatar-dot ${getMemberAvatarClass(t.from)}">${escapeHtmlAttr(t.from.charAt(0).toUpperCase())}</span><span>${escapeHtmlAttr(t.from)}</span></span>
                        <span class="transfer-arrow-pill">轉帳給 <i class="fas fa-arrow-right ms-1"></i></span>
                        <span class="transfer-person-chip"><span class="member-avatar-dot ${getMemberAvatarClass(t.to)}">${escapeHtmlAttr(t.to.charAt(0).toUpperCase())}</span><span>${escapeHtmlAttr(t.to)}</span></span>
                    </div>
                    <span class="transfer-badge-amt num-tabular">${BASE_CURR} ${BASE_SYM}${t.amt.toFixed(1)}</span>
                </div>`).join('')
                : `<div class="transfer-modern-empty"><i class="fas fa-check-circle me-1"></i>大家帳目已平衡，無需互相轉帳！</div>`;

            settleEl.innerHTML = `<div class="member-balance-list">${cardsHtml}</div>
                <div class="transfer-modern-box">
                    <div class="transfer-modern-header">
                        <span class="transfer-header-left"><span class="transfer-header-icon"><i class="fas fa-paper-plane"></i></span><span>建議轉帳結算明細</span></span>
                    </div>
                    <div class="transfer-modern-list">${transferHtml}</div>
                </div>`;
        }

        /* =====================================================================
         * 模組 8：雲端拉取/覆蓋視窗、匯率抓取、JSON 匯出入與重置
         * ===================================================================== */
        function openCloudPullChoiceModal() {
            const url = getGasSyncUrl();
            if (!url) return alert('請先貼上 Google Apps Script Web App 網址。');
            const modalEl = document.getElementById('cloudPullModeModal');
            if (!modalEl || !window.bootstrap?.Modal) return syncFromGoogleSheet(false, { forcePull: true, pullMode: 'merge' });
            window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
        }

        async function executeCloudPullWithMode(mode) {
            const modalEl = document.getElementById('cloudPullModeModal');
            if (modalEl && window.bootstrap?.Modal) window.bootstrap.Modal.getOrCreateInstance(modalEl).hide();
            const isReplace = mode === 'replace';
            const runPull = async () => {
                if (isReplace) {
                    setLocalClearedState(false);
                }
                const ok = await syncFromGoogleSheet(false, { forcePull: true, pullMode: isReplace ? 'replace' : 'merge' });
                if (ok && isReplace && isCloudAutoSyncEnabled()) {
                    clearAllGuardFlags();
                    updateCloudSyncBadge('已同步', 'success');
                }
            };
            if (!isReplace) {
                showActionConfirmModal({
                    titleHtml: `<i class="fas fa-code-branch text-primary me-2"></i>確認執行合併拉取`,
                    descHtml: `如有紀錄在雲端已被其他裝置或使用者刪除，繼續合併將會保留在本機並設為「僅本機」。要繼續執行合併嗎？`,
                    buttons: [
                        {
                            variant: 'primary',
                            label: '<i class="fas fa-check me-1"></i> 繼續執行合併',
                            sublabel: '對比雲端與本機資料，雲端已不存在的紀錄將保留於本機。',
                            onClick: runPull
                        },
                        {
                            variant: 'secondary',
                            label: '取消',
                            sublabel: '中止此次合併，本機帳本維持原狀。'
                        }
                    ]
                });
                return;
            }
            await runPull();
        }

        async function pushAllToGoogleSheet(silent = false) {
            const url = getGasSyncUrl();
            if (!url) { if (!silent) alert('請先貼上 Google Apps Script Web App 網址。'); return; }
            const executeOverwrite = async () => {
                const curExpenses = getExpenses();
                if (curExpenses.length > 0) captureFullLedgerToLocalVault();
                const nowIso = new Date().toISOString();
                const cleanedExpenses = clearAllDetachedFromCloudFlags(curExpenses).map(item => ({
                    ...item,
                    updatedAt: nowIso
                }));
                localStorage.setItem(SK.expenses, JSON.stringify(cleanedExpenses));
                localStorage.removeItem(SK.tombstones);
                localStorage.removeItem(SK.pendingCloudDelete);
                clearOfflinePendingState();
                setLastSeenRestoredAt(nowIso);
                updateCalculations(false);
                clearAllGuardFlags();
                await enqueueCloudSync({ silent, mergeBeforePush: false, forceOverwrite: true, clearResetAt: true, restoredAt: nowIso });
                if (!isBrowserOffline()) {
                    localStorage.setItem(SK.gasAutoSync, 'true');
                    setSyncHeldUntilAction(false);
                    syncAutoSyncControlsUI();
                }
            };
            if (!silent) {
                const allLocal = getExpenses();
                const uploadPriv = shouldUploadPrivateExpenses();
                const detachedCount = allLocal.filter(x => x?.detachedFromCloud === true).length;
                const localOnlySkipCount = uploadPriv ? 0 : allLocal.filter(x => x?.detachedFromCloud !== true && isLocalOnlyPrivateExpense(x)).length;
                const willUploadCount = Math.max(0, allLocal.length - localOnlySkipCount);
                const skipHint = localOnlySkipCount > 0 ? `<br><span class="text-muted small">（另有 <b>${localOnlySkipCount}</b> 筆僅本機個人帳將略過，不會上傳至雲端）</span>` : '';
                const detachedHint = detachedCount > 0 ? `<br><span class="text-warning-emphasis small">※ 包含 <b>${detachedCount}</b> 筆先前鎖定為「僅本機」的紀錄，本次覆蓋將解除鎖定${uploadPriv ? '並一併上傳' : '（若為純個人帳仍會略過）'}。</span>` : '';
                showActionConfirmModal({
                    titleHtml: `<i class="fas fa-cloud-upload-alt text-danger me-2"></i>確認整批覆蓋上傳`,
                    descHtml: `確定要將目前本機可上傳的 <b>${willUploadCount}</b> 筆開支紀錄<b>完整覆蓋</b>寫入 Google Sheet 嗎？${skipHint}${detachedHint}`,
                    buttons: [
                        {
                            variant: 'danger',
                            label: '<i class="fas fa-cloud-upload-alt me-1"></i> 完整覆蓋上傳（以本機為準）',
                            sublabel: '以這台裝置現有紀錄完整覆蓋 Google Sheet 雲端資料，操作前會先留底本機保險箱。',
                            onClick: executeOverwrite
                        },
                        { variant: 'secondary', label: '取消操作', sublabel: '保留目前雲端與本機狀態不作覆蓋。' }
                    ]
                });
                return;
            }
            await executeOverwrite();
        }

        async function fetchLiveExchangeRate(source = 'main') {
            if (!HAS_FOREIGN_CURR) return;
            const icon = document.getElementById(source === 'settings' ? 'iconRefreshCfgRate' : 'iconRefreshMainRate');
            if (icon) icon.classList.add('fa-spin');
            try {
                const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(FOREIGN_CURR)}`, { cache: 'no-store' });
                const data = await res.json();
                const r = Number(data?.rates?.[BASE_CURR]);
                if (!r || isNaN(r)) throw new Error('無法取得匯率');
                const val = (r * 100).toFixed(2);
                const inp = document.getElementById(source === 'settings' ? 'cfgDefaultRate' : 'rateForeign100');
                if (inp) inp.value = val;
                if (source !== 'settings') {
                    updateCalculations();
                    const ts = document.getElementById('rateLiveTimestamp');
                    if (ts) ts.textContent = `已更新 (${new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false })})`;
                }
                showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已更新即時匯率：100 ${FOREIGN_CURR} = ${val} ${BASE_CURR}`);
            } catch (e) {
                alert(`取得即時匯率失敗：${e.message}`);
            } finally {
                if (icon) icon.classList.remove('fa-spin');
            }
        }

        function downloadJsonFile(payload, prefix) {
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = `${prefix}-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
        }

        function exportExpensesJson() {
            downloadJsonFile({ version: '3.0', tripId: TRIP_CONFIG.tripId, exportedAt: new Date().toISOString(), rate100ToBase: parseFloat(document.getElementById('rateForeign100')?.value) || DEFAULT_RATE, expenses: getExpenses() }, TRIP_CONFIG.exportFilePrefix);
        }

        function triggerImportExpensesJson() {
            const inp = document.getElementById('importJsonFileInput');
            if (inp) { inp.value = ''; inp.click(); }
        }

        function handleImportExpensesFile(e) {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const parsed = JSON.parse(String(reader.result || '{}'));
                    const rawList = Array.isArray(parsed) ? parsed : (parsed.expenses || parsed.vaultItems?.map(v => v.item) || []);
                    const imported = normalizeImportedExpenseList(rawList);
                    if (!imported.length) return alert('檔案中沒有有效的開支紀錄。');
                    showActionConfirmModal({
                        titleHtml: `<i class="fas fa-file-import text-primary me-2"></i>選擇匯入還原方式`,
                        descHtml: `檔案內共包含 <b>${imported.length}</b> 筆開支紀錄，請選擇如何套用到目前帳本：`,
                        buttons: [
                            {
                                variant: 'primary',
                                label: '<i class="fas fa-code-branch me-1"></i> 合併補上（保留現有紀錄）',
                                sublabel: '保留目前本機帳本，並補上／更新檔案中的紀錄。',
                                onClick: () => {
                                    const map = new Map(getExpenses().map(i => [String(i.id), i]));
                                    imported.forEach(i => map.set(String(i.id), { ...i, updatedAt: new Date().toISOString() }));
                                    const next = Array.from(map.values());
                                    const syncNote = applyRestoredLedgerState(next, imported.map(i => String(i.id)), 'import');
                                    showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已合併匯入 ${imported.length} 筆紀錄${syncNote}`, 3200);
                                }
                            },
                            {
                                variant: 'outline-danger',
                                label: '<i class="fas fa-sync-alt me-1"></i> 完整取代（以檔案為準）',
                                sublabel: '以匯入的檔案完整覆蓋目前本機開支清單。',
                                onClick: () => {
                                    const next = imported.map(i => ({ ...i, updatedAt: new Date().toISOString() }));
                                    const syncNote = applyRestoredLedgerState(next, next.map(i => String(i.id)), 'import');
                                    showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已完整取代為 ${next.length} 筆紀錄${syncNote}`, 3200);
                                }
                            },
                            { variant: 'secondary', label: '取消' }
                        ]
                    });
                } catch (err) { alert(`JSON 解析失敗：${err.message}`); }
            };
            reader.readAsText(file, 'utf-8');
        }

        function executeLocalReset(resetRate = false) {
            flushAllPendingDeletesImmediately();
            const cur = getExpenses();
            if (cur.length) captureFullLedgerToLocalVault();
            const prevAutoSync = isCloudAutoSyncEnabled();
            localStorage.setItem(SK.expenses, '[]');
            localStorage.removeItem(SK.tombstones);
            localStorage.removeItem(SK.pendingEdited);
            localStorage.removeItem(SK.pendingCloudDelete);
            clearOfflinePendingState();
            if (resetRate) localStorage.removeItem(SK.rate);
            setRestoredGuardState(false);
            setImportedHoldState(false);
            setLocalClearedState(true);
            setSyncHeldUntilAction(true);
            localStorage.setItem(SK.gasAutoSync, 'false');
            syncAutoSyncControlsUI();
            if (resetRate) initDynamicConfigUI();
            else updateCalculations();
            const syncNote = prevAutoSync ? '，並已停止 Google Sheet 自動同步' : '';
            showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已清空本地開支並保留保險箱${syncNote}`, 2800);
        }

        async function handleResetAction() {
            const res = await openInputPromptModal({
                titleHtml: `<i class="fas fa-lock text-danger me-2"></i>安全驗證`,
                fields: [{ id: 'pwd', type: 'password', label: `請輸入管理密碼（預設 ${RESET_PASSCODE}）以重置開支狀態`, placeholder: '輸入密碼' }],
                confirmLabel: '下一步'
            });
            if (!res) return;
            if (String(res.pwd).trim() !== String(RESET_PASSCODE)) return alert('密碼錯誤，操作已取消。');

            showActionConfirmModal({
                titleHtml: `<i class="fas fa-trash-alt text-danger me-2"></i>選擇重置開支方式`,
                descHtml: `密碼驗證通過。請選擇是否僅清空這台裝置的本地開支，或連同 Google Sheet 雲端資料一併清空：`,
                buttons: [
                    {
                        variant: 'primary',
                        label: '<i class="fas fa-mobile-alt me-1"></i> 僅清空本地（不影響雲端＋停止同步）',
                        sublabel: '清空這台裝置的開支紀錄（保留本機保險箱），並自動停止雲端同步。',
                        onClick: () => executeLocalReset(true)
                    },
                    {
                        variant: 'danger',
                        label: '<i class="fas fa-cloud-upload-alt me-1"></i> 本地＋雲端一併清空',
                        sublabel: '清空這台裝置與 Google Sheet 雲端所有開支紀錄（保留本機保險箱）。',
                        onClick: async () => {
                            flushAllPendingDeletesImmediately();
                            const cur = getExpenses();
                            if (cur.length) captureFullLedgerToLocalVault();
                            const resetIso = new Date().toISOString();
                            localStorage.setItem(SK.expenses, '[]');
                            localStorage.removeItem(SK.tombstones);
                            localStorage.removeItem(SK.pendingEdited);
                            localStorage.removeItem(SK.pendingCloudDelete);
                            clearOfflinePendingState();
                            localStorage.removeItem(SK.rate);
                            setLocalClearedState(false);
                            setRestoredGuardState(false);
                            setImportedHoldState(false);
                            setSyncHeldUntilAction(false);
                            setLastSeenResetAt(resetIso);
                            initDynamicConfigUI();
                            if (getGasSyncUrl()) {
                                await enqueueCloudSync({
                                    silent: false,
                                    mergeBeforePush: false,
                                    forceOverwrite: true,
                                    resetAt: resetIso
                                });
                                if (!isBrowserOffline()) {
                                    localStorage.setItem(SK.gasAutoSync, 'true');
                                    setSyncHeldUntilAction(false);
                                    syncAutoSyncControlsUI();
                                }
                            }
                            showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已清空本地與雲端開支紀錄，並已開啟自動同步`);
                        }
                    },
                    { variant: 'secondary', label: '取消' }
                ]
            });
        }

        /* =====================================================================
         * 模組 9：動態介面初始化與設定分頁管理
         * ===================================================================== */
        const SETTINGS_ZONE_DEFS = [
            { id: 'tripInfo', icon: 'fas fa-passport', title: '行程基本資訊' },
            { id: 'members', icon: 'fas fa-users', title: '參與人與分攤設定' },
            { id: 'currency', icon: 'fas fa-coins', title: '幣別與預設匯率' },
            { id: 'days', icon: 'fas fa-calendar-day', title: '行程天數與消費類別' },
            { id: 'danger', icon: 'fas fa-exclamation-triangle text-danger', title: '重置開支狀態', extraCardClass: 'settings-danger-zone' }
        ];
        const expandedSettingsZones = new Set(['tripInfo']);
        let settingsDraftMembers = [], settingsDraftMemberShares = {}, settingsDraftCustomSplit = [];

        function renderSettingsAccordionShells() {
            const host = document.getElementById('settingsCollapsibleZonesHost');
            if (!host || host.dataset.built === '1') return;
            host.innerHTML = SETTINGS_ZONE_DEFS.map(z => {
                const open = expandedSettingsZones.has(z.id);
                return `<div class="accounting-zone collapsible-zone-card ${z.extraCardClass || ''}">
                    <button type="button" class="collapsible-zone-header" id="settingsZoneBtn-${z.id}" aria-expanded="${open}" onclick="toggleSettingsZoneAccordion('${z.id}')">
                        <div class="collapsible-zone-header-top">
                            <div class="collapsible-zone-title-group">
                                <div class="accounting-title"><i class="${z.icon} me-2"></i>${z.title}</div>
                                <span class="collapsible-zone-count-pill" id="settingsZoneSummaryPill-${z.id}"></span>
                            </div>
                            <span class="collapsible-zone-status"><span id="settingsZoneHint-${z.id}">${open ? '展開中' : '已收合'}</span><i class="fas fa-chevron-down collapse-chevron" id="settingsZoneChevron-${z.id}" style="transform:${open ? 'rotate(180deg)' : 'rotate(0deg)'};"></i></span>
                        </div>
                    </button>
                    <div class="collapsible-zone-body ${open ? 'open' : ''}" id="settingsZoneBody-${z.id}"></div>
                </div>`;
            }).join('');
            SETTINGS_ZONE_DEFS.forEach(z => {
                const tpl = document.getElementById(`settingsContent-${z.id}`), body = document.getElementById(`settingsZoneBody-${z.id}`);
                if (tpl && body) body.appendChild(tpl.content.cloneNode(true));
            });
            host.dataset.built = '1';
        }

        function toggleSettingsZoneAccordion(id, force = null) {
            const next = typeof force === 'boolean' ? force : !expandedSettingsZones.has(id);
            next ? expandedSettingsZones.add(id) : expandedSettingsZones.delete(id);
            setCollapsibleElementState({
                bodyId: `settingsZoneBody-${id}`,
                btnId: `settingsZoneBtn-${id}`,
                hintId: `settingsZoneHint-${id}`,
                chevId: `settingsZoneChevron-${id}`,
                open: next
            });
        }

        function setAllSettingsZonesExpanded(open) { SETTINGS_ZONE_DEFS.forEach(z => toggleSettingsZoneAccordion(z.id, open)); }

        function syncSettingsZoneSummaryPills() {
            const setPill = (id, txt) => { const el = document.getElementById(`settingsZoneSummaryPill-${id}`); if (el) el.textContent = txt; };
            setPill('tripInfo', document.getElementById('cfgTripTitle')?.value.trim() || TRIP_CONFIG.tripTitle);
            setPill('members', `共 ${settingsDraftMembers.length || ALL_MEMBERS.length} 人`);
            const baseC = (document.getElementById('cfgBaseCurrency')?.value || BASE_CURR).trim().toUpperCase();
            const forC = (document.getElementById('cfgForeignCurrency')?.value || FOREIGN_CURR).trim().toUpperCase();
            setPill('currency', document.getElementById('cfgEnableForeignCurrency')?.checked && forC ? `${baseC} / ${forC}` : `${baseC} 單幣別`);
            setPill('days', `${document.querySelectorAll('#settingsDaysContainer .settings-day-row').length || dayMetaList.length} 天`);
            setPill('danger', '需密碼');
        }

        function switchMainTab(tabName) {
            const isSettings = tabName === 'settings';
            document.getElementById('tab-accounting')?.classList.toggle('active', !isSettings);
            document.getElementById('tab-settings')?.classList.toggle('active', isSettings);
            const btn = document.getElementById('headerSettingsToggleBtn');
            if (btn) btn.classList.toggle('is-active', isSettings);
            const icon = document.getElementById('headerSettingsToggleIcon');
            if (icon) icon.className = isSettings ? 'fas fa-times' : 'fas fa-cog';
            if (isSettings) { renderSettingsAccordionShells(); populateSettingsFormFromConfig(); }
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        function toggleHeaderSettingsTab() {
            switchMainTab(document.getElementById('tab-settings')?.classList.contains('active') ? 'accounting' : 'settings');
        }

        function populateSettingsFormFromConfig() {
            renderSettingsAccordionShells();
            const reg = getTripsRegistry();
            if (!reg[TRIP_CONFIG.tripId]) saveTripToRegistry(TRIP_CONFIG);
            const allIds = Object.keys(getTripsRegistry());
            const sel = document.getElementById('cfgTripIdSelector');
            if (sel) sel.innerHTML = allIds.map(id => `<option value="${escapeHtmlAttr(id)}" ${id === TRIP_CONFIG.tripId ? 'selected' : ''}>${escapeHtmlAttr(id)} — ${escapeHtmlAttr(getTripsRegistry()[id]?.tripTitle || '')}</option>`).join('');
            document.getElementById('cfgDeleteTripBtn').disabled = allIds.length <= 1;
            document.getElementById('cfgTripIdSourceHint').textContent = `已建立 ${allIds.length} 組行程`;
            document.getElementById('settingsCurrentTripBadge').textContent = `tripId: ${TRIP_CONFIG.tripId}`;

            document.getElementById('cfgTripId').value = TRIP_CONFIG.tripId;
            document.getElementById('cfgTripTitle').value = TRIP_CONFIG.tripTitle;
            document.getElementById('cfgTripSubtitle').value = TRIP_CONFIG.tripSubtitle;
            document.getElementById('cfgPeriodLabel').value = TRIP_CONFIG.periodLabel;
            document.getElementById('cfgBaseCurrency').value = BASE_CURR;
            document.getElementById('cfgBaseCurrencySymbol').value = BASE_SYM;
            document.getElementById('cfgEnableForeignCurrency').checked = HAS_FOREIGN_CURR;
            document.getElementById('cfgForeignCurrency').value = FOREIGN_CURR || 'JPY';
            document.getElementById('cfgForeignCurrencySymbol').value = FOREIGN_SYM || '¥';
            document.getElementById('cfgDefaultRate').value = DEFAULT_RATE.toFixed(2);
            toggleSettingsForeignCurrencyFields();

            settingsDraftMembers = [...ALL_MEMBERS];
            settingsDraftMemberShares = { ...MEMBER_SHARES };
            settingsDraftCustomSplit = [...TRIP_CONFIG.defaultSplitMembers];
            renderSettingsMembersUI();
            selectSettingsSplitMode(TRIP_CONFIG.defaultSplitMode || 'all');

            const daysBox = document.getElementById('settingsDaysContainer');
            daysBox.innerHTML = '';
            const todayParts = getSystemTodayParts();
            TRIP_CONFIG.days.forEach((d, idx) => {
                const parsed = parseCalendarYMD(d.fullDate) || addCalendarDays(todayParts, idx);
                appendSettingsDayRow(d.dayLabel, d.date || formatShortDateDDMM(parsed), formatFullDateIso(parsed));
            });
            document.getElementById('cfgCategoriesInput').value = DEFAULT_CATEGORIES.join(', ');
            document.getElementById('cfgResetPasscode').value = RESET_PASSCODE;
            syncSettingsZoneSummaryPills();
        }

        function onSelectTripIdInSettings(targetId) {
            const clean = sanitizeTripId(targetId, '');
            const reg = getTripsRegistry();
            if (!clean || !reg[clean]) return;
            flushAllPendingDeletesImmediately();
            localStorage.setItem(GLOBAL_ACTIVE_TRIP_ID_KEY, clean);
            refreshDerivedConfigGlobals(reg[clean]);
            initDynamicConfigUI();
            populateSettingsFormFromConfig();
            if (getGasSyncUrl() && isCloudAutoSyncEnabled()) syncFromGoogleSheet(true);
            showCopyToast(`<i class="fas fa-exchange-alt text-primary me-1"></i> 已切換至行程：${clean}`);
        }

        function createNewTripIdInSettings() {
            const inp = document.getElementById('cfgNewTripIdInput');
            const clean = sanitizeTripId(inp?.value, '');
            if (!clean) return alert('請先輸入有效的 tripId（英數字、底線或連字號）。');
            const reg = getTripsRegistry();
            if (reg[clean]) { inp.value = ''; return onSelectTripIdInSettings(clean); }
            const newCfg = saveTripToRegistry({ ...DEFAULT_TRIP_CONFIG, tripId: clean, tripTitle: clean, defaultGasWebAppUrl: getGasSyncUrl() });
            inp.value = '';
            refreshDerivedConfigGlobals(newCfg);
            initDynamicConfigUI();
            populateSettingsFormFromConfig();
            showCopyToast(`<i class="fas fa-plus-circle text-success me-1"></i> 已建立新行程：${clean}`);
        }

        function deleteSelectedTripFromSettings() {
            const reg = getTripsRegistry();
            if (Object.keys(reg).length <= 1) return;
            const target = TRIP_CONFIG.tripId;
            showActionConfirmModal({
                titleHtml: `<i class="fas fa-trash-alt text-danger me-2"></i>確認刪除行程設定`,
                descHtml: `確定要刪除行程「<b>${escapeHtmlAttr(target)}</b>」及其本機開支資料嗎？<br><span class="text-muted">（此操作將永久移除該行程在這台裝置的本機資料。）</span>`,
                buttons: [
                    {
                        variant: 'danger',
                        label: '<i class="fas fa-trash-alt me-1"></i> 確定刪除此行程',
                        onClick: () => {
                            flushAllPendingDeletesImmediately();
                            const keys = buildStorageKeysForTrip(target);
                            Object.values(keys).forEach(k => localStorage.removeItem(k));
                            delete reg[target];
                            localStorage.setItem(GLOBAL_TRIPS_REGISTRY_KEY, JSON.stringify(reg));
                            const nextId = Object.keys(reg)[0];
                            localStorage.setItem(GLOBAL_ACTIVE_TRIP_ID_KEY, nextId);
                            refreshDerivedConfigGlobals(reg[nextId]);
                            initDynamicConfigUI();
                            populateSettingsFormFromConfig();
                            showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已刪除行程 ${target}`);
                        }
                    },
                    { variant: 'secondary', label: '取消' }
                ]
            });
        }

        function onManualTripIdInputChange(val) {
            const clean = sanitizeTripId(val, TRIP_CONFIG.tripId);
            document.getElementById('cfgTripId').value = clean;
            document.getElementById('settingsCurrentTripBadge').textContent = `tripId: ${clean}`;
        }

        function toggleSettingsForeignCurrencyFields() {
            const on = document.getElementById('cfgEnableForeignCurrency')?.checked;
            const box = document.getElementById('cfgForeignCurrencyFields');
            if (box) box.style.display = on ? 'flex' : 'none';
        }

        function onSettingsCurrencyCodeChange(kind, val) {
            const c = String(val || '').trim().toUpperCase();
            const map = { HKD: '$', USD: 'USD$', TWD: 'NT$', JPY: '¥', CNY: '¥', EUR: '€', GBP: '£', KRW: '₩', THB: '฿', SGD: 'S$' };
            if (map[c]) document.getElementById(kind === 'base' ? 'cfgBaseCurrencySymbol' : 'cfgForeignCurrencySymbol').value = map[c];
        }

        function renderSettingsMembersUI() {
            document.getElementById('settingsMemberCountBadge').textContent = `共 ${settingsDraftMembers.length} 人`;
            document.getElementById('settingsMembersList').innerHTML = settingsDraftMembers.map((m, idx) => {
                const sh = settingsDraftMemberShares[m] || 1;
                return `<span class="settings-member-chip">
                    <span class="member-avatar-dot avatar-palette-${idx % 8}">${escapeHtmlAttr(m.charAt(0).toUpperCase())}</span>
                    <span>${escapeHtmlAttr(m)}</span>
                    <input type="number" min="0.5" step="0.5" value="${sh}" class="form-control form-control-sm text-center fw-bold text-primary px-1 py-0" style="width:46px;height:22px;font-size:0.75rem;" onchange="settingsDraftMemberShares['${escapeHtmlAttr(m)}']=Math.max(0.5,parseFloat(this.value)||1);syncSettingsSplitDivisors();">
                    <span class="text-muted" style="font-size:0.72rem;">份</span>
                    ${settingsDraftMembers.length > 1 ? `<button type="button" class="settings-chip-action danger" onclick="removeMemberInSettings('${escapeHtmlAttr(m)}')"><i class="fas fa-times"></i></button>` : ''}
                </span>`;
            }).join('');

            const pSel = document.getElementById('cfgDefaultPayer'), curP = pSel.value || TRIP_CONFIG.defaultPayer;
            pSel.innerHTML = settingsDraftMembers.map(m => `<option value="${escapeHtmlAttr(m)}" ${m === curP ? 'selected' : ''}>${escapeHtmlAttr(m)}</option>`).join('');
            document.getElementById('cfgCustomSplitMembersList').innerHTML = settingsDraftMembers.map(m => `<button type="button" class="split-member-btn ${settingsDraftCustomSplit.includes(m) ? 'active' : ''}" onclick="toggleSettingsCustomSplit('${escapeHtmlAttr(m)}')">${escapeHtmlAttr(m)}</button>`).join('');
            syncSettingsSplitDivisors();
            syncSettingsZoneSummaryPills();
        }

        function syncSettingsSplitDivisors() {
            const allSum = settingsDraftMembers.reduce((s, m) => s + (settingsDraftMemberShares[m] || 1), 0);
            const cusSum = settingsDraftCustomSplit.reduce((s, m) => s + (settingsDraftMemberShares[m] || 1), 0);
            const aEl = document.getElementById('cfgAllMemberDivisor'); if (aEl) aEl.textContent = formatShareNumber(allSum);
            const cEl = document.getElementById('cfgCustomMemberDivisor'); if (cEl) cEl.textContent = formatShareNumber(cusSum);
        }

        function addMemberInSettings() {
            const inp = document.getElementById('settingsNewMemberInput'), name = String(inp?.value || '').trim();
            if (!name || settingsDraftMembers.includes(name)) return;
            settingsDraftMembers.push(name); settingsDraftMemberShares[name] = 1; settingsDraftCustomSplit.push(name);
            inp.value = ''; renderSettingsMembersUI();
        }

        function removeMemberInSettings(name) {
            if (settingsDraftMembers.length <= 1) return;
            settingsDraftMembers = settingsDraftMembers.filter(m => m !== name);
            settingsDraftCustomSplit = settingsDraftCustomSplit.filter(m => m !== name);
            delete settingsDraftMemberShares[name];
            renderSettingsMembersUI();
        }

        function selectSettingsSplitMode(mode) {
            document.getElementById('cfgDefaultSplitMode').value = mode;
            document.querySelectorAll('#cfgSplitModeToggle .type-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.splitMode === mode));
            document.getElementById('cfgCustomSplitWrap').style.display = mode === 'custom' ? 'block' : 'none';
        }

        function toggleSettingsCustomSplit(name) {
            if (settingsDraftCustomSplit.includes(name)) {
                if (settingsDraftCustomSplit.length <= 1) return;
                settingsDraftCustomSplit = settingsDraftCustomSplit.filter(m => m !== name);
            } else settingsDraftCustomSplit.push(name);
            renderSettingsMembersUI();
        }

        function syncCascadeDatesFromRow(changedRow) {
            const rows = Array.from(document.querySelectorAll('#settingsDaysContainer .settings-day-row'));
            const startIdx = rows.indexOf(changedRow);
            if (startIdx < 0) return;
            const anchorParts = parseCalendarYMD(changedRow.querySelector('.cfg-day-full')?.value);
            if (!anchorParts) return;
            for (let i = startIdx; i < rows.length; i++) {
                const p = addCalendarDays(anchorParts, i - startIdx);
                const fullInp = rows[i].querySelector('.cfg-day-full');
                const shortInp = rows[i].querySelector('.cfg-day-short');
                if (fullInp) fullInp.value = formatFullDateIso(p);
                if (shortInp) shortInp.value = formatShortDateDDMM(p);
            }
        }

        function appendSettingsDayRow(label, shortDate, fullDate) {
            const box = document.getElementById('settingsDaysContainer');
            const idx = box.querySelectorAll('.settings-day-row').length;
            const defaultParts = addCalendarDays(getSystemTodayParts(), idx);
            const parsed = parseCalendarYMD(fullDate) || defaultParts;
            const row = document.createElement('div');
            row.className = 'settings-day-row';
            row.innerHTML = `<input type="text" class="form-control form-control-sm fw-bold cfg-day-label" value="${escapeHtmlAttr(label || `Day ${idx + 1}`)}">
                <input type="text" class="form-control form-control-sm text-center cfg-day-short" value="${escapeHtmlAttr(shortDate || formatShortDateDDMM(parsed))}" readonly tabindex="-1">
                <input type="date" class="form-control form-control-sm cfg-day-full" value="${escapeHtmlAttr(formatFullDateIso(parsed))}">
                <button type="button" class="btn btn-outline-danger btn-sm px-2" onclick="this.closest('.settings-day-row').remove();syncSettingsZoneSummaryPills();"><i class="fas fa-times"></i></button>`;
            row.querySelector('.cfg-day-full')?.addEventListener('change', () => syncCascadeDatesFromRow(row));
            box.appendChild(row);
        }

        function addDayRowInSettings() {
            const rows = Array.from(document.querySelectorAll('#settingsDaysContainer .settings-day-row'));
            const idx = rows.length;
            const prevRow = rows[idx - 1];
            const prevParts = prevRow ? parseCalendarYMD(prevRow.querySelector('.cfg-day-full')?.value) : null;
            const nextParts = prevParts ? addCalendarDays(prevParts, 1) : addCalendarDays(getSystemTodayParts(), idx);
            appendSettingsDayRow(`Day ${idx + 1}`, formatShortDateDDMM(nextParts), formatFullDateIso(nextParts));
            syncSettingsZoneSummaryPills();
        }

        function saveTripSettingsFromUI() {
            const rows = Array.from(document.querySelectorAll('#settingsDaysContainer .settings-day-row'));
            const todayParts = getSystemTodayParts();
            const days = rows.map((r, idx) => {
                const parsed = parseCalendarYMD(r.querySelector('.cfg-day-full')?.value) || addCalendarDays(todayParts, idx);
                return {
                    dayLabel: r.querySelector('.cfg-day-label').value.trim() || `Day ${idx + 1}`,
                    date: r.querySelector('.cfg-day-short').value.trim() || formatShortDateDDMM(parsed),
                    fullDate: formatFullDateSlash(parsed)
                };
            });
            const hasForeign = document.getElementById('cfgEnableForeignCurrency').checked;
            const nextForeignCurr = hasForeign ? String(document.getElementById('cfgForeignCurrency').value || '').trim().toUpperCase() : '';
            const nextBaseCurr = String(document.getElementById('cfgBaseCurrency').value || '').trim().toUpperCase() || BASE_CURR;
            if (HAS_FOREIGN_CURR && FOREIGN_CURR && (!hasForeign || nextForeignCurr !== FOREIGN_CURR || nextBaseCurr !== BASE_CURR)) {
                const activeRateBeforeSwitch = parseFloat(document.getElementById('rateForeign100')?.value) || DEFAULT_RATE;
                if (activeRateBeforeSwitch > 0) {
                    const curRecords = getExpenses();
                    let stamped = false;
                    const updatedRecords = curRecords.map(it => {
                        const c = String(it.currency || '').trim().toUpperCase();
                        if (c === FOREIGN_CURR && !(Number(it.rate100ToBase) > 0)) {
                            stamped = true;
                            return { ...it, rate100ToBase: Number(activeRateBeforeSwitch.toFixed(4)) };
                        }
                        return it;
                    });
                    if (stamped) {
                        localStorage.setItem(SK.expenses, JSON.stringify(updatedRecords));
                    }
                }
            }
            const newCfg = saveTripToRegistry({
                tripId: document.getElementById('cfgTripId').value,
                tripTitle: document.getElementById('cfgTripTitle').value,
                tripSubtitle: document.getElementById('cfgTripSubtitle').value,
                periodLabel: document.getElementById('cfgPeriodLabel').value,
                baseCurrency: document.getElementById('cfgBaseCurrency').value,
                baseCurrencySymbol: document.getElementById('cfgBaseCurrencySymbol').value,
                foreignCurrency: hasForeign ? document.getElementById('cfgForeignCurrency').value : '',
                foreignCurrencySymbol: hasForeign ? document.getElementById('cfgForeignCurrencySymbol').value : '',
                defaultRate100ToBase: parseFloat(document.getElementById('cfgDefaultRate').value) || 1.00,
                members: settingsDraftMembers,
                memberShares: settingsDraftMemberShares,
                defaultSplitMode: document.getElementById('cfgDefaultSplitMode').value,
                defaultSplitMembers: settingsDraftCustomSplit,
                defaultPayer: document.getElementById('cfgDefaultPayer').value,
                days: days.length ? days : buildDefaultTodayDayList(),
                categories: document.getElementById('cfgCategoriesInput').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
                resetPasscode: document.getElementById('cfgResetPasscode').value,
                defaultGasWebAppUrl: getGasSyncUrl()
            });

            refreshDerivedConfigGlobals(newCfg);
            if (newCfg.foreignCurrency && newCfg.defaultRate100ToBase > 0) {
                localStorage.setItem(SK.rate, Number(newCfg.defaultRate100ToBase).toFixed(2));
            }
            TripSettingsCloudSync.markLocalSettingsSaved(newCfg);
            initDynamicConfigUI();
            if (isCloudAutoSyncEnabled() && getGasSyncUrl()) TripSettingsCloudSync.pushSettingsToCloud().catch(() => {});
            showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 行程設定已儲存並套用！`);
            switchMainTab('accounting');
        }

       function initDynamicConfigUI(options = {}) {
            const deferHeavyWork = Boolean(options.deferHeavyWork);

            document.title = TRIP_CONFIG.tripTitle;
            document.getElementById('headerTripTitle').textContent = TRIP_CONFIG.tripTitle;
            const subEl = document.getElementById('headerTripSubtitle');
            const subTxt = [TRIP_CONFIG.tripSubtitle, TRIP_CONFIG.periodLabel].filter(Boolean).join(' · ');
            subEl.textContent = subTxt;
            subEl.style.display = subTxt ? 'block' : 'none';

            document.getElementById('exchangeRateRow').style.display = HAS_FOREIGN_CURR ? 'flex' : 'none';
            document.getElementById('foreignSubtotalWrap').style.display = HAS_FOREIGN_CURR ? 'inline' : 'none';
            document.getElementById('baseCurrencyLabel1').textContent = BASE_CURR;
            if (HAS_FOREIGN_CURR) {
                document.getElementById('ratePrefixText').textContent = `100 ${FOREIGN_CURR} =`;
                document.getElementById('rateSuffixText').textContent = BASE_CURR;
                document.getElementById('foreignCurrencyLabel1').textContent = FOREIGN_CURR;
                const savedRate = parseFloat(localStorage.getItem(SK.rate));
                document.getElementById('rateForeign100').value = (savedRate > 0 ? savedRate : DEFAULT_RATE).toFixed(2);
            }

            document.getElementById('expDate').innerHTML = dayMetaList.map(d => `<option value="${escapeHtmlAttr(d.dateVal)}">${escapeHtmlAttr(d.dayLabel)} (${escapeHtmlAttr(d.date)})</option>`).join('');
            const opSel = document.getElementById('currentOperatorSelect');
            if (opSel) {
                const curOp = getCurrentOperatorName();
                opSel.innerHTML = ALL_MEMBERS.map(m => `<option value="${escapeHtmlAttr(m)}" ${m === curOp ? 'selected' : ''}>${escapeHtmlAttr(m)}</option>`).join('');
                if (!localStorage.getItem(SK.currentOperator) && curOp) {
                    localStorage.setItem(SK.currentOperator, curOp);
                }
            }
            const activeOp = getCurrentOperatorName();
            const defaultPayerVal = ALL_MEMBERS.includes(activeOp) ? activeOp : TRIP_CONFIG.defaultPayer;
            document.getElementById('expPayer').innerHTML = ALL_MEMBERS.map(m => `<option value="${escapeHtmlAttr(m)}" ${m === defaultPayerVal ? 'selected' : ''}>${escapeHtmlAttr(m)}</option>`).join('');
            document.getElementById('expCategoryToggle').innerHTML = DEFAULT_CATEGORIES.map((c, idx) => `<button type="button" class="category-toggle-btn ${idx === 0 ? 'active' : ''}" data-category="${escapeHtmlAttr(c)}" onclick="selectFormCategory(this.dataset.category)">${escapeHtmlAttr(c)}</button>`).join('');
            document.getElementById('expCategory').value = DEFAULT_CATEGORIES[0];

            document.getElementById('expSplitToggle').innerHTML = ALL_MEMBERS.map(m => `<button type="button" class="split-member-btn" data-member="${escapeHtmlAttr(m)}" onclick="toggleFormSplitMember(this.dataset.member)">${escapeHtmlAttr(m)}</button>`).join('');
            formSplitMembers = computeDefaultFormSplitMembers();
            syncFormSplitButtonsUI();

            const currOpts = HAS_FOREIGN_CURR ? [FOREIGN_CURR, BASE_CURR] : [BASE_CURR];
            document.getElementById('expCurrencyToggle').innerHTML = currOpts.map((c, idx) => `<button type="button" class="type-toggle-btn ${idx === 0 ? 'active' : ''}" data-currency="${c}" onclick="selectFormCurrency('${c}')">${c}</button>`).join('');
            selectFormCurrency(currOpts[0]);

            document.getElementById('filterDaySelect').innerHTML = `<option value="ALL">全部天數</option>` + dayMetaList.map(d => `<option value="${escapeHtmlAttr(d.dayLabel)}">${escapeHtmlAttr(d.dayLabel)} (${escapeHtmlAttr(d.date)})</option>`).join('');
            const dayChipStrip = document.getElementById('ledgerDayChipStrip');
            if (dayChipStrip) {
                dayChipStrip.innerHTML = `<button type="button" class="ledger-day-chip" data-day="ALL" onclick="selectLedgerDayChip('ALL')"><span class="ledger-day-tile-main">全部</span><span class="ledger-day-tile-sub">全程</span></button>` +
                    dayMetaList.map(d => {
                        const mainTxt = escapeHtmlAttr(d.dayLabel || '');
                        const subTxt = escapeHtmlAttr(d.date || '');
                        return `<button type="button" class="ledger-day-chip" data-day="${escapeHtmlAttr(d.dayLabel)}" onclick="selectLedgerDayChip('${escapeHtmlAttr(d.dayLabel)}')"><span class="ledger-day-tile-main">${mainTxt}</span><span class="ledger-day-tile-sub">${subTxt}</span></button>`;
                    }).join('');
                syncLedgerDayChipsUI();
            }
            document.getElementById('filterPayerSelect').innerHTML = `<option value="ALL">全部付款人</option>` + ALL_MEMBERS.map(m => `<option value="${escapeHtmlAttr(m)}">${escapeHtmlAttr(m)}</option>`).join('');
            const ovSel = document.getElementById('overviewMemberSelect');
            ovSel.innerHTML = ALL_MEMBERS.map(m => `<option value="${escapeHtmlAttr(m)}">${escapeHtmlAttr(m)}</option>`).join('');
            if (!ALL_MEMBERS.includes(overviewMember)) {
                overviewMember = ALL_MEMBERS.includes(activeOp) ? activeOp : ALL_MEMBERS[0];
            }
            ovSel.value = overviewMember;

            document.getElementById('gasSyncUrlInput').value = customGasUrlOverride || TRIP_CONFIG.defaultGasWebAppUrl;

            const ledgerExpanded = isZoneExpanded('ledger');
            ['addForm', 'ledger', 'settlement', 'dataSuite'].forEach(z => applyZoneAccordionState(z, isZoneExpanded(z)));
            syncAutoSyncControlsUI();
            syncPrivatePrefToggleUI();

            if (deferHeavyWork) {
                updateCalculations(!ledgerExpanded);
                syncDataSuiteHeaderSummary();
                setTimeout(() => {
                    if (!ledgerExpanded) updateCalculations(false);
                    renderLocalVaultUI();
                }, 80);
            } else {
                renderLocalVaultUI();
                updateCalculations();
            }
        }

        function resolveAllowedParentOrigin() {
            const ALLOWED_HOSTS = new Set([
                'kaholaumike-dot.github.io',
                'localhost',
                '127.0.0.1'
            ]);
            try {
                if (document.referrer) {
                    const refUrl = new URL(document.referrer);
                    if (ALLOWED_HOSTS.has(refUrl.hostname)) {
                        return refUrl.origin;
                    }
                }
            } catch {}
            return '*';
        }

        function navigateBackToHost(e) {
            if (e) e.preventDefault();
            flushAllPendingDeletesImmediately();
            try {
                if (window.parent && window.parent !== window) {
                    postMessageToParent({ type: 'NAVIGATE_BACK_TO_ITINERARY', source: 'expense-final' });
                    return;
                }
            } catch {}
            if (window.history.length > 1) {
                window.history.back();
            } else {
                window.location.href = 'https://kaholaumike-dot.github.io/my-website/tokyo.html';
            }
        }

        document.addEventListener('DOMContentLoaded', () => {
            applyThemeMode(resolveInitialThemeMode());
            initDynamicConfigUI({ deferHeavyWork: true });
            notifyHostIframeReady();

            const historyListEl = document.getElementById('historyCardList');
            if (historyListEl) {
                const expClickHandlers = {
                    'toggle-edit': id => toggleExpenseEdit(id),
                    'finish-edit': id => finishExpenseEdit(id),
                    'set-cat': (id, el) => setItemCategory(id, el.dataset.category),
                    'toggle-member': (id, el) => toggleItemSplitMember(id, el.dataset.member),
                    'toggle-share': id => toggleEditShareAdjust(id),
                    'reset-share': id => resetItemMemberShares(id),
                    'toggle-more': id => toggleEditMoreFields(id),
                    'remove': id => removeExpense(id)
                };
                historyListEl.addEventListener('click', e => {
                    const el = e.target.closest('[data-exp-action]');
                    const id = el?.closest('.expense-item-card')?.dataset.itemId;
                    if (el && id && expClickHandlers[el.dataset.expAction]) expClickHandlers[el.dataset.expAction](id, el);
                });
                historyListEl.addEventListener('input', e => {
                    const el = e.target.closest('[data-exp-change="field"]');
                    const id = el?.closest('.expense-item-card')?.dataset.itemId;
                    if (!el || !id) return;
                    const field = el.dataset.field;
                    if (field === 'name' || field === 'amount' || field === 'rate100ToBase') {
                        updateItemField(id, field, el.value);
                    }
                });
                historyListEl.addEventListener('change', e => {
                    const el = e.target.closest('[data-exp-change]');
                    const id = el?.closest('.expense-item-card')?.dataset.itemId;
                    if (!el || !id) return;
                    if (el.dataset.expChange === 'share') updateItemMemberShare(id, el.dataset.member, el.value);
                    else if (el.dataset.expChange === 'field') updateItemField(id, el.dataset.field, el.value);
                });
            }

            window.addEventListener('beforeunload', flushAllPendingDeletesImmediately);
            window.addEventListener('pagehide', flushAllPendingDeletesImmediately);

            window.addEventListener('scroll', () => {
                document.getElementById('backToTopBtn')?.classList.toggle('show', window.scrollY > 300);
            });

            window.addEventListener('online', () => {
                if (!isCloudAutoSyncEnabled() || !getGasSyncUrl()) return;
                if (isProtectedHoldRequired()) {
                    setSyncHeldUntilAction(true);
                    syncAutoSyncControlsUI();
                    updateCloudSyncBadge(getArmedHoldBadgeText(), 'held');
                    return;
                }
                if (hasPendingLocalMutations()) {
                    flushPendingMutationsToCloud('網路已恢復連線');
                } else {
                    syncFromGoogleSheet(true);
                }
            });

            window.addEventListener('offline', () => {
                if (!isCloudAutoSyncEnabled()) return;
                updateCloudSyncBadge(hasPendingLocalMutations() ? '離線待同步' : '離線中', 'secondary');
            });

            let lastAutoSyncCheckTs = 0;
            const VISIBILITY_SYNC_COOLDOWN_MS = 30 * 1000;
            const BACKGROUND_POLL_INTERVAL_MS = 120 * 1000;

            function canRunSilentBackgroundSync() {
                if (document.visibilityState !== 'visible') return false;
                if (!getGasSyncUrl() || !isCloudAutoSyncEnabled() || isBrowserOffline()) return false;
                if (isProtectedHoldRequired() || isApplyingCloudData) return false;
                if (typeof editingExpenseIds !== 'undefined' && editingExpenseIds.size > 0) return false;
                if (document.getElementById('tab-settings')?.classList.contains('active')) return false;
                return true;
            }

            async function runSilentBackgroundSync(reason = 'background') {
                if (!canRunSilentBackgroundSync()) return;
                lastAutoSyncCheckTs = Date.now();
                if (hasPendingLocalMutations()) {
                    flushPendingMutationsToCloud(reason === 'visibility' ? '切回分頁自動補傳' : '背景自動補傳');
                } else {
                    await syncFromGoogleSheet(true);
                }
            }

            window.onHeaderRefreshClick = async function onHeaderRefreshClick() {
                const btn = document.getElementById('headerRefreshBtn');
                if (btn?.classList.contains('is-spinning')) return;

                if (!getGasSyncUrl()) {
                    renderSyncIndicators();
                    showCopyToast('<i class="fas fa-exclamation-triangle text-warning me-1"></i> 尚未設定 Google Sheet 同步網址');
                    return;
                }
                if (isBrowserOffline()) {
                    renderSyncIndicators(hasPendingLocalMutations() ? '離線待同步' : '離線中', 'secondary');
                    showCopyToast('<i class="fas fa-wifi text-warning me-1"></i> 目前處於離線狀態，無法連線雲端');
                    return;
                }

                if (isCloudAutoSyncEnabled() && (isSyncHeldUntilAction() || isProtectedHoldRequired())) {
                    clearAllGuardFlags();
                }

                btn?.classList.add('is-spinning');
                renderSyncIndicators('雲端讀取中...', 'syncing');
                try {
                    if (hasPendingLocalMutations()) {
                        flushPendingMutationsToCloud('手動重新整理補傳');
                        await cloudSyncQueue;
                    } else {
                        await syncFromGoogleSheet(false);
                    }
                    lastAutoSyncCheckTs = Date.now();
                } finally {
                    renderSyncIndicators();
                    setTimeout(() => btn?.classList.remove('is-spinning'), 300);
                }
            };

            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState !== 'visible') return;
                const now = Date.now();
                if (now - lastAutoSyncCheckTs < VISIBILITY_SYNC_COOLDOWN_MS) return;
                runSilentBackgroundSync('visibility');
            });

            setInterval(() => {
                if (!canRunSilentBackgroundSync()) return;
                runSilentBackgroundSync('poll');
            }, BACKGROUND_POLL_INTERVAL_MS);

            if (getGasSyncUrl() && isCloudAutoSyncEnabled()) {
                if (isProtectedHoldRequired()) {
                    setSyncHeldUntilAction(true);
                    syncAutoSyncControlsUI();
                    updateCloudSyncBadge(getArmedHoldBadgeText(), 'held');
                } else if (isBrowserOffline()) {
                    updateCloudSyncBadge(hasPendingLocalMutations() ? '離線待同步' : '離線中', 'secondary');
                } else {
                    setTimeout(() => {
                        if (!getGasSyncUrl() || !isCloudAutoSyncEnabled() || isBrowserOffline()) return;
                        if (isProtectedHoldRequired()) return;
                        if (hasPendingLocalMutations()) {
                            flushPendingMutationsToCloud('啟動自動補傳離線變更');
                        } else {
                            setSyncHeldUntilAction(false);
                            syncFromGoogleSheet(true);
                        }
                    }, 220);
                }
            }
        });

// === 動態類別設定 + 每日內類別收合（預設收合）+ 唯讀 Badge ===
    const expandedDayCategoryGroups = new Set();

    function getDynamicCategoryOrder(items) {
        const configured = Array.isArray(typeof TRIP_CONFIG !== 'undefined' && TRIP_CONFIG?.categories)
            ? TRIP_CONFIG.categories.map(c => (typeof c === 'string' ? c : c.name)).filter(Boolean)
            : [];
        const seen = new Set(configured);
        const extra = [];
        items.forEach(i => {
            const cat = i.category || '其他';
            if (!seen.has(cat)) {
                seen.add(cat);
                extra.push(cat);
            }
        });
        return [...configured, ...extra];
    }

    const activeDayCategoryFilters = new Map();

    function getDayCategoryFilterState(dayKey) {
        if (!activeDayCategoryFilters.has(dayKey)) {
            activeDayCategoryFilters.set(dayKey, { mode: 'summary', cats: new Set() });
        }
        return activeDayCategoryFilters.get(dayKey);
    }

    function selectDaySummaryMode(dayKey) {
        const st = getDayCategoryFilterState(dayKey);
        st.mode = 'summary';
        st.cats.clear();
        if (typeof updateCalculations === 'function') updateCalculations();
    }

    function selectExpandAllDayCategories(dayKey, grp) {
        const st = getDayCategoryFilterState(dayKey);
        const order = getDynamicCategoryOrder(grp || []);
        const presentCats = order.filter(cat => (grp || []).some(i => (i.category || '其他') === cat));
        st.mode = 'expand_all';
        st.cats = new Set(presentCats);
        if (typeof updateCalculations === 'function') updateCalculations();
    }

    function toggleDayCategoryGroup(dayKey, catName, grp) {
        const st = getDayCategoryFilterState(dayKey);
        const order = getDynamicCategoryOrder(grp || []);
        const presentCats = order.filter(cat => (grp || []).some(i => (i.category || '其他') === cat));

        if (st.mode === 'summary') {
            st.cats.clear();
            st.cats.add(catName);
            st.mode = 'custom';
        } else if (st.mode === 'expand_all') {
            st.cats = new Set(presentCats);
            st.cats.delete(catName);
            if (st.cats.size === 0) {
                st.mode = 'summary';
            } else {
                st.mode = 'custom';
            }
        } else {
            if (st.cats.has(catName)) st.cats.delete(catName);
            else st.cats.add(catName);
            if (st.cats.size === 0) {
                st.mode = 'summary';
            } else if (presentCats.length > 0 && presentCats.every(c => st.cats.has(c))) {
                st.mode = 'expand_all';
            } else {
                st.mode = 'custom';
            }
        }
        if (typeof updateCalculations === 'function') updateCalculations();
    }

    function expandDayCategoryFromOverview(dayKey, catName) {
        const st = getDayCategoryFilterState(dayKey);
        st.mode = 'custom';
        st.cats.clear();
        st.cats.add(catName);
        if (typeof updateCalculations === 'function') updateCalculations();
    }

    function renderDayCategorySummaryStrip(dayKey, grp, rate100) {
        const order = getDynamicCategoryOrder(grp);
        const st = getDayCategoryFilterState(dayKey);
        const presentCats = order.filter(cat => grp.some(i => (i.category || '其他') === cat));
        const isSummaryActive = st.mode === 'summary';
        const isExpandAllActive = st.mode === 'expand_all' || (st.mode === 'custom' && presentCats.length > 0 && presentCats.every(c => st.cats.has(c)));
        const escKey = escapeHtmlAttr(dayKey);

        const chips = [
            `<button type="button" class="day-cat-chip ${isSummaryActive ? 'active' : ''}" onclick="event.stopPropagation(); selectDaySummaryMode('${escKey}')">總覽</button>`,
            `<button type="button" class="day-cat-chip ${isExpandAllActive ? 'active' : ''}" onclick="event.stopPropagation(); selectExpandAllDayCategoriesByKey('${escKey}')">展開全部</button>`
        ];
        presentCats.forEach(cat => {
            const active = !isSummaryActive && st.cats.has(cat);
            chips.push(`<button type="button" class="day-cat-chip ${active ? 'active' : ''}" onclick="event.stopPropagation(); toggleDayCategoryGroupByKey('${escKey}', '${escapeHtmlAttr(cat)}')">${escapeHtmlAttr(cat)}</button>`);
        });
        return `<div class="day-cat-filter-strip" onclick="event.stopPropagation();">${chips.join('')}</div>`;
    }

    const latestDayGroupItemsCache = new Map();

    function selectExpandAllDayCategoriesByKey(dayKey) {
        selectExpandAllDayCategories(dayKey, latestDayGroupItemsCache.get(dayKey) || []);
    }

    function toggleDayCategoryGroupByKey(dayKey, catName) {
        toggleDayCategoryGroup(dayKey, catName, latestDayGroupItemsCache.get(dayKey) || []);
    }

    function renderDayCategoryGroupsHtml(dayKey, grp, rate100, isOrphan) {
        latestDayGroupItemsCache.set(dayKey, grp);
        const order = getDynamicCategoryOrder(grp);
        const st = getDayCategoryFilterState(dayKey);
        const escKey = escapeHtmlAttr(dayKey);

        if (st.mode === 'summary' || (st.mode === 'custom' && st.cats.size === 0)) {
            const rows = order.map(cat => {
                const catItems = grp.filter(i => (i.category || '其他') === cat);
                if (!catItems.length) return '';
                const catSum = catItems.reduce((s, i) => s + (convertItemToBase(i, rate100) || 0), 0);
                return `<div class="day-cat-summary-row" onclick="expandDayCategoryFromOverview('${escKey}', '${escapeHtmlAttr(cat)}')">
                    <span class="day-cat-summary-meta">
                        <span>${escapeHtmlAttr(cat)}</span>
                        <span class="day-cat-summary-count">${catItems.length} 筆</span>
                    </span>
                    <span class="day-cat-summary-total">${formatBaseDayTotal(catSum)} <i class="fas fa-chevron-right ms-1" style="font-size:0.72rem;opacity:0.65;"></i></span>
                </div>`;
            }).filter(Boolean).join('');
            return `<div class="day-cat-summary-list">${rows}</div>`;
        }

        const orderedSelected = st.mode === 'expand_all'
            ? order.filter(cat => grp.some(i => (i.category || '其他') === cat))
            : order.filter(cat => st.cats.has(cat));

        return orderedSelected.map(cat => {
            const catItems = grp.filter(i => (i.category || '其他') === cat);
            if (!catItems.length) return '';
            const catSum = catItems.reduce((s, i) => s + (convertItemToBase(i, rate100) || 0), 0);
            const cardsHtml = catItems.map(i => renderSwipableExpenseCard(i, rate100, isOrphan)).join('');
            return `<div class="day-selected-cat-heading">
                <span>${escapeHtmlAttr(cat)} (${catItems.length} 筆)</span>
                <span>
                    ${formatBaseDayTotal(catSum)}
                    <button type="button" class="btn btn-link btn-sm p-0 ms-2 text-decoration-none" style="font-size:0.74rem;font-weight:700;" onclick="event.stopPropagation(); selectDaySummaryMode('${escKey}')">返回總覽</button>
                </span>
            </div>${cardsHtml}`;
        }).filter(Boolean).join('');
    }

    // === 手機左滑刪除（串接既有 removeExpense 2 秒復原與編輯鎖定） ===
    let activeSwipedCardId = null;
    let suppressClickUntil = 0;

    function renderSwipableExpenseCard(item, rate100, isOrphan) {
        const cardHtml = renderExpenseCardHtml(item, rate100, isOrphan);
        const id = escapeHtmlAttr(item.id);
        return `<div class="swipe-card-container ${activeSwipedCardId === item.id ? 'is-swiped' : ''}" data-swipe-id="${id}">
            <button type="button" class="swipe-delete-action" aria-label="刪除此筆紀錄" onclick="handleSwipeDelete('${id}')">
                <i class="fas fa-trash-alt"></i>刪除
            </button>
            <div class="swipe-card-track">${cardHtml}</div>
        </div>`;
    }

    function handleSwipeDelete(id) {
        activeSwipedCardId = null;
        if (typeof removeExpense === 'function') removeExpense(id);
    }

    (function bindSwipeDeleteGestures() {
        let startX = 0, startY = 0, activeEl = null, isHorizontal = false;

        document.addEventListener('touchstart', (e) => {
            const container = e.target.closest('.swipe-card-container');
            if (!container) return;
            const id = container.dataset.swipeId;
            if ((typeof editingExpenseIds !== 'undefined' && editingExpenseIds.has(id)) || container.querySelector('.expense-edit-panel')) {
                activeEl = null;
                return;
            }
            if (activeSwipedCardId && activeSwipedCardId !== id) {
                document.querySelectorAll('.swipe-card-container.is-swiped').forEach(el => el.classList.remove('is-swiped'));
                activeSwipedCardId = null;
            }
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            activeEl = container;
            isHorizontal = false;
        }, { passive: true });

        document.addEventListener('touchmove', (e) => {
            if (!activeEl) return;
            const dx = e.touches[0].clientX - startX;
            const dy = e.touches[0].clientY - startY;
            if (!isHorizontal && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
                isHorizontal = true;
            }
        }, { passive: true });

        document.addEventListener('touchend', (e) => {
            if (!activeEl) return;
            const dx = e.changedTouches[0].clientX - startX;
            if (isHorizontal) {
                suppressClickUntil = Date.now() + 280;
                if (dx < -48) {
                    activeEl.classList.add('is-swiped');
                    activeSwipedCardId = activeEl.dataset.swipeId;
                } else if (dx > 24) {
                    activeEl.classList.remove('is-swiped');
                    if (activeSwipedCardId === activeEl.dataset.swipeId) activeSwipedCardId = null;
                }
            }
            activeEl = null;
        }, { passive: true });

        function collapseSwipedCard() {
            if (!activeSwipedCardId) return;
            document.querySelectorAll('.swipe-card-container.is-swiped').forEach(el => el.classList.remove('is-swiped'));
            activeSwipedCardId = null;
        }

        document.addEventListener('click', (e) => {
            if (Date.now() < suppressClickUntil) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (activeSwipedCardId && !e.target.closest('.swipe-card-container')) {
                collapseSwipedCard();
            }
        }, true);

        window.addEventListener('scroll', () => {
            if (activeSwipedCardId) collapseSwipedCard();
        }, { passive: true });
    })();

    // === 安全算式計算機（遞迴下降解析器，零 eval） ===
    (function initAmountCalculator() {
        let calcExpr = '';
        const openBtn = document.getElementById('btnOpenCalc');
        const modalEl = document.getElementById('amountCalcModal');
        const exprEl = document.getElementById('calcExprDisplay');
        const previewEl = document.getElementById('calcResultPreview');
        const errEl = document.getElementById('calcErrorMsg');
        const applyBtn = document.getElementById('btnApplyCalcAmount');
        if (!openBtn || !modalEl) return;

        function safeEvalExpression(input) {
            const cleaned = input.replace(/\s+/g, '');
            const tokens = cleaned.match(/(\d+(\.\d+)?|\.\d+|[()+\-*/])/g);
            if (!tokens || tokens.join('') !== cleaned) {
                throw new Error('算式格式錯誤');
            }
            let pos = 0;
            const peek = () => tokens[pos];
            const consume = () => tokens[pos++];

            function parseExpr() {
                let val = parseTerm();
                while (peek() === '+' || peek() === '-') {
                    const op = consume();
                    const rhs = parseTerm();
                    val = op === '+' ? val + rhs : val - rhs;
                }
                return val;
            }
            function parseTerm() {
                let val = parseFactor();
                while (peek() === '*' || peek() === '/') {
                    const op = consume();
                    const rhs = parseFactor();
                    if (op === '/') {
                        if (Math.abs(rhs) < 1e-12) throw new Error('不可除以零');
                        val /= rhs;
                    } else {
                        val *= rhs;
                    }
                }
                return val;
            }
            function parseFactor() {
                const t = peek();
                if (t === '(') {
                    consume();
                    const val = parseExpr();
                    if (consume() !== ')') throw new Error('括號未閉合');
                    return val;
                }
                if (t === '+') { consume(); return parseFactor(); }
                if (t === '-') { consume(); return -parseFactor(); }
                if (t !== undefined && !isNaN(Number(t))) {
                    consume();
                    return Number(t);
                }
                throw new Error('算式不完整');
            }

            const result = parseExpr();
            if (pos !== tokens.length) throw new Error('算式格式錯誤');
            if (!Number.isFinite(result)) throw new Error('數值異常');
            if (result < 0) throw new Error('金額不可為負數');
            return result;
        }

        function refreshCalcUI() {
            exprEl.textContent = calcExpr || '0';
            errEl.textContent = '';
            if (!calcExpr) { previewEl.textContent = '0'; return null; }
            try {
                const val = safeEvalExpression(calcExpr);
                const rounded = Math.round(val * 100) / 100;
                previewEl.textContent = String(rounded);
                return rounded;
            } catch (err) {
                previewEl.textContent = '—';
                errEl.textContent = err.message;
                return null;
            }
        }

        openBtn.addEventListener('click', () => {
            const curVal = parseFloat(document.getElementById('expAmount')?.value);
            if (Number.isFinite(curVal) && curVal > 0) calcExpr = String(curVal);
            else if (!calcExpr) calcExpr = '';
            refreshCalcUI();
            bootstrap.Modal.getOrCreateInstance(modalEl).show();
        });

        modalEl.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-calc]');
            if (!btn) return;
            const key = btn.dataset.calc;
            if (key === 'C') calcExpr = '';
            else if (key === 'BACK') calcExpr = calcExpr.slice(0, -1);
            else if (key === '=') {
                const val = refreshCalcUI();
                if (val !== null) calcExpr = String(val);
            } else {
                calcExpr += key;
            }
            refreshCalcUI();
        });

        applyBtn.addEventListener('click', () => {
            const val = refreshCalcUI();
            if (val === null || val < 0) return;
            const amountInput = document.getElementById('expAmount');
            amountInput.value = String(val);
            amountInput.dispatchEvent(new Event('input', { bubbles: true }));
            amountInput.dispatchEvent(new Event('change', { bubbles: true }));
            bootstrap.Modal.getOrCreateInstance(modalEl).hide();
        });
    })();
